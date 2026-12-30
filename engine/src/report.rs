//! O relatório em JSON. Sem data nem número aleatório: a mesma entrada gera os mesmos bytes, e
//! por isso o hash do arquivo serve de prova.
use blend_contract_sdk::pool::WASM as POOL_WASM;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::config::Pool;
use crate::plan::{decimal, Adjustment, Options, Plan};
use crate::refusal::Refusal;
use crate::scenario::{self, Scenario, EVENTS};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub schema: u32,
    pub engine: &'static str,
    /// SHA-256 do arquivo de configuração lido.
    pub config_sha256: String,
    pub subject: Subject,
    pub test: Test,
    pub scenarios: Vec<Scenario>,
    pub limits: [Limit; 4],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Subject {
    pub network: String,
    pub pool: String,
    pub name: String,
    pub ledger: u32,
    pub pool_wasm: String,
    pub engine_wasm: String,
    /// `false` se o pool roda um contrato diferente do simulado.
    pub same_contract: bool,
    pub backstop_usd: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Test {
    pub collateral: String,
    pub collateral_asset: String,
    pub collateral_issuer: Option<String>,
    pub debt: String,
    pub can_freeze: bool,
    /// O emissor marca saldos novos como confiscáveis.
    pub clawback_on_new_balances: bool,
    /// O saldo que o pool tem hoje pode ser confiscado. `null` se ele nunca teve o ativo.
    pub clawback_on_current_balance: Option<bool>,
    pub c_factor: String,
    pub borrower_collateral: String,
    pub borrower_collateral_usd: String,
    pub initial_borrow: String,
    pub adjustments: Vec<Adjustment>,
}

const LIMITS: [Limit; 4] =
    [Limit::FreshPool, Limit::TwoReservesOnly, Limit::HypotheticalSizes, Limit::NoBackstopAuction];

/// O que o teste não cobre.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Limit {
    /// Recria um pool novo com a configuração lida; não copia as posições dos usuários.
    FreshPool,
    /// Recria só a garantia e o ativo emprestado.
    TwoReservesOnly,
    /// O tamanho das posições e a queda de preço são hipóteses, não previsões.
    HypotheticalSizes,
    /// Não simula o leilão em que o fundo de proteção paga a dívida ruim.
    NoBackstopAuction,
}

pub fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn parse(config_json: &str) -> Result<Pool, Refusal> {
    serde_json::from_str(config_json).map_err(|e| Refusal::UnreadableConfig { detail: e.to_string() })
}

/// Cada cenário tem seu próprio ambiente, então podem rodar ao mesmo tempo.
pub fn simulate(plan: &Plan) -> Result<Vec<Scenario>, Refusal> {
    std::thread::scope(|s| {
        let running: Vec<_> = EVENTS.map(|event| s.spawn(move || scenario::run(plan, event))).into();
        running.into_iter().map(|t| t.join().map_err(|_| Refusal::ScenarioStopped))
            .collect()
    })
}

pub fn build(config_json: &str, options: &Options) -> Result<Report, Refusal> {
    let pool = parse(config_json)?;
    let (plan, reserves) = Plan::new(&pool, options)?;
    let scenarios = simulate(&plan)?;
    let engine_wasm = sha256(POOL_WASM);
    let issuer = reserves.collateral.powers.unwrap_or_default();
    Ok(Report {
        schema: 1,
        engine: concat!("simulado-engine/", env!("CARGO_PKG_VERSION")),
        config_sha256: sha256(config_json.as_bytes()),
        test: Test {
            collateral: reserves.collateral.code.clone(),
            collateral_asset: reserves.collateral.asset.clone(),
            collateral_issuer: reserves.collateral.issuer.clone(),
            debt: reserves.debt.code.clone(),
            can_freeze: issuer.auth_revocable,
            clawback_on_new_balances: issuer.clawback_enabled,
            clawback_on_current_balance: reserves.collateral.pool_balance.as_ref().map(|b| b.clawback),
            c_factor: decimal(plan.collateral_config.c_factor.into()),
            borrower_collateral: decimal(plan.borrower_collateral),
            borrower_collateral_usd: decimal(plan.collateral_usd(plan.borrower_collateral)),
            initial_borrow: decimal(plan.initial_borrow),
            adjustments: plan.adjustments.clone(),
        },
        subject: Subject {
            same_contract: engine_wasm == pool.pool_wasm,
            engine_wasm,
            network: pool.network,
            pool: pool.pool,
            name: pool.name,
            ledger: pool.ledger,
            pool_wasm: pool.pool_wasm,
            backstop_usd: decimal(pool.backstop_usdc),
        },
        scenarios,
        limits: LIMITS,
    })
}
