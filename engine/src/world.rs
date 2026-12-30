//! Uma cópia nova do pool: contratos reais da Blend, dois ativos e quatro participantes.
use blend_contract_sdk::{pool, testutils::BlendFixture};
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, EnvTestConfig, IssuerFlags, Ledger as _, StellarAssetContract},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, String, Symbol,
};

use crate::config::Powers;
use crate::plan::Plan;

pub const SCALAR_7: i128 = 10_000_000;
const RATE: i128 = 1_000_000_000_000;

#[derive(Clone, Copy)]
#[repr(u32)]
pub enum Action {
    Supply = 0,
    Withdraw = 1,
    SupplyCollateral = 2,
    Borrow = 4,
    WithdrawCollateral = 3,
    Repay = 5,
    FillLiquidation = 6,
}

#[contracttype]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}
#[contracttype]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}
/// Oráculo SEP-40 mínimo: guarda um preço por ativo, sempre atual.
#[contract]
pub struct Oracle;
#[contractimpl]
impl Oracle {
    pub fn __constructor(e: Env, decimals: u32) {
        e.storage().instance().set(&0u32, &decimals);
    }
    pub fn set(e: Env, asset: Address, price: i128) {
        e.storage().instance().set(&asset, &price);
    }
    pub fn decimals(e: Env) -> u32 {
        e.storage().instance().get(&0u32).unwrap()
    }
    pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
        let Asset::Stellar(id) = asset else { return None };
        let price = e.storage().instance().get(&id)?;
        Some(PriceData { price, timestamp: e.ledger().timestamp() })
    }
}

pub struct World<'a> {
    pub env: Env,
    pub pool: pool::Client<'a>,
    pub backstop: Address,
    oracle: OracleClient<'a>,
    pub collateral: Address,
    pub debt: Address,
    /// Depositou o ativo emprestado.
    pub lender: Address,
    /// Depositou o mesmo ativo da garantia, sem dever nada.
    pub holder: Address,
    pub borrower: Address,
    pub liquidator: Address,
}

fn issue(env: &Env, powers: Powers) -> StellarAssetContract {
    let sac = env.register_stellar_asset_contract_v2(Address::generate(env));
    for (on, flag) in [
        (powers.auth_required, IssuerFlags::RequiredFlag),
        (powers.auth_revocable, IssuerFlags::RevocableFlag),
        (powers.clawback_enabled, IssuerFlags::ClawbackEnabledFlag),
    ] {
        if on {
            sac.issuer().set_flag(flag);
        }
    }
    sac
}

impl<'a> World<'a> {
    /// Sobe o pool e abre as posições do plano, até o empréstimo inicial.
    /// `approve_liquidator` só importa quando o emissor exige autorização de quem recebe o ativo.
    pub fn new(plan: &Plan, approve_liquidator: bool) -> World<'a> {
        let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_760_000_000;
            l.sequence_number = 1_000;
            l.min_temp_entry_ttl = 1_000_000;
            l.min_persistent_entry_ttl = 1_000_000;
            l.max_entry_ttl = 10_000_000;
        });

        let deployer = Address::generate(&env);
        let blnd = issue(&env, Powers::default()).address();
        let usdc = issue(&env, Powers::default()).address();
        let blend = BlendFixture::deploy(&env, &deployer, &blnd, &usdc);
        // O limite de recursos da rede não é o objeto do teste.
        env.cost_estimate().budget().reset_unlimited();

        let oracle = OracleClient::new(&env, &env.register(Oracle, (plan.oracle_decimals,)));
        let collateral = issue(&env, plan.powers).address();
        // O ativo emprestado fica sem poderes: assim o resultado só mede o emissor da garantia.
        let debt = issue(&env, Powers::default()).address();
        oracle.set(&collateral, &plan.collateral_price);
        oracle.set(&debt, &plan.debt_price);

        let id = blend.pool_factory.deploy(
            &deployer,
            &String::from_str(&env, "simulado"),
            &BytesN::from_array(&env, &[7; 32]),
            &oracle.address,
            &plan.backstop_take_rate,
            &plan.max_positions,
            &plan.min_collateral,
        );
        let pool = pool::Client::new(&env, &id);
        for (asset, config) in [(&collateral, &plan.collateral_config), (&debt, &plan.debt_config)] {
            pool.queue_set_reserve(asset, &config.into());
            pool.set_reserve(asset);
        }
        blend.backstop.deposit(&deployer, &id, &(50_001 * SCALAR_7));
        pool.set_status(&0);

        let w = World {
            backstop: blend.backstop.address.clone(),
            lender: Address::generate(&env),
            holder: Address::generate(&env),
            borrower: Address::generate(&env),
            liquidator: Address::generate(&env),
            env, pool, oracle, collateral, debt,
        };
        if plan.powers.auth_required {
            for who in [&w.pool.address, &w.holder, &w.borrower] {
                w.issuer().set_authorized(who, &true);
            }
            if approve_liquidator {
                w.issuer().set_authorized(&w.liquidator, &true);
            }
        }
        w.issuer().mint(&w.holder, &plan.holder_collateral);
        w.issuer().mint(&w.borrower, &plan.borrower_collateral);
        let debt_issuer = StellarAssetClient::new(&w.env, &w.debt);
        debt_issuer.mint(&w.lender, &plan.lender_supply);
        debt_issuer.mint(&w.liquidator, &(plan.lender_supply * 2));

        w.submit(&w.lender, Action::Supply, &w.debt, plan.lender_supply).expect("depósito do credor");
        w.submit(&w.holder, Action::Supply, &w.collateral, plan.holder_collateral).expect("depósito do ativo");
        w.submit(&w.borrower, Action::SupplyCollateral, &w.collateral, plan.borrower_collateral).expect("garantia");
        w.submit(&w.borrower, Action::Borrow, &w.debt, plan.initial_borrow).expect("empréstimo inicial");
        w
    }

    /// Cliente do SAC da garantia, com as funções que só o emissor pode chamar.
    pub fn issuer(&self) -> StellarAssetClient<'a> {
        StellarAssetClient::new(&self.env, &self.collateral)
    }

    pub fn balance(&self, asset: &Address, who: &Address) -> i128 {
        TokenClient::new(&self.env, asset).balance(who)
    }

    pub fn submit(&self, who: &Address, action: Action, address: &Address, amount: i128) -> Result<(), std::string::String> {
        self.submit_all(who, &[(action, address, amount)])
    }

    pub fn submit_all(&self, who: &Address, actions: &[(Action, &Address, i128)]) -> Result<(), std::string::String> {
        let mut requests = vec![&self.env];
        for (action, address, amount) in actions {
            requests.push_back(pool::Request {
                request_type: *action as u32,
                address: (*address).clone(),
                amount: *amount,
            });
        }
        match self.pool.try_submit(who, who, who, &requests) {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(e)) => Err(format!("{e:?}")),
            Err(Ok(e)) => Err(format!("{e:?}")),
            Err(Err(e)) => Err(format!("{e:?}")),
        }
    }

    /// Saldo do ativo no pool segundo a contabilidade dele: depositado menos emprestado.
    pub fn expected_balance(&self, asset: &Address) -> i128 {
        let d = self.pool.get_reserve(asset).data;
        d.b_supply * d.b_rate / RATE - d.d_supply * d.d_rate / RATE
    }

    /// Quanto `who` tem a receber do pool nesse ativo.
    pub fn claim(&self, who: &Address, asset: &Address) -> i128 {
        let r = self.pool.get_reserve(asset);
        let p = self.pool.get_positions(who);
        let tokens = p.supply.get(r.config.index).unwrap_or(0) + p.collateral.get(r.config.index).unwrap_or(0);
        tokens * r.data.b_rate / RATE
    }

    pub fn owed(&self, who: &Address, asset: &Address) -> i128 {
        let r = self.pool.get_reserve(asset);
        self.pool.get_positions(who).liabilities.get(r.config.index).unwrap_or(0) * r.data.d_rate / RATE
    }

    /// Tenta sacar tudo; se não der, saca o que o pool ainda tem. Devolve o recebido e a recusa.
    pub fn withdraw_most(&self, who: &Address, action: Action, asset: &Address) -> (i128, Option<std::string::String>) {
        let before = self.balance(asset, who);
        let claim = self.claim(who, asset);
        if claim == 0 {
            return (0, None);
        }
        let mut refusal = None;
        // Os 0,1% de folga cobrem o arredondamento da taxa de juros.
        let available = self.balance(asset, &self.pool.address);
        for amount in [claim + 1, available, available * 999 / 1000] {
            if amount <= 0 {
                continue;
            }
            match self.submit(who, action, asset, amount) {
                Ok(()) => return (self.balance(asset, who) - before, refusal),
                Err(e) => refusal = refusal.or(Some(e)),
            }
        }
        (0, refusal)
    }

    pub fn set_collateral_price(&self, price: i128) {
        self.oracle.set(&self.collateral, &price);
    }

    pub fn advance_to(&self, ledger: u32) {
        self.env.ledger().with_mut(|l| {
            l.timestamp += u64::from(ledger - l.sequence_number) * 5;
            l.sequence_number = ledger;
        });
    }
}
