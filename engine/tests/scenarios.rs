//! Congela o comportamento da Blend v2 que o produto denuncia, na configuração do pool da testnet.
use simulado_engine::{
    cap::{suggest, Suggestion},
    plan::{Adjustment, Options},
    refusal::Refusal,
    report::{build, sha256, Report},
    scenario::{Event, Failure, Outcome, Skip},
};

const TESTNET: &str = include_str!("../configs/testnet-rwa.json");

fn options() -> Options {
    Options { asset: "RWATEST".into(), debt: "USDC".into(), size_usd: 100_000, c_factor: None }
}
fn outcome(r: &Report, event: Event) -> &Outcome {
    let s = r.scenarios.iter().find(|s| s.event == event).unwrap();
    s.outcome.as_ref().unwrap_or_else(|| panic!("{event:?} não rodou: {:?}", s.reason))
}
/// Devolve a configuração com um campo do RWA trocado.
fn edited(change: impl Fn(&mut serde_json::Value)) -> String {
    let mut v: serde_json::Value = serde_json::from_str(TESTNET).unwrap();
    change(&mut v["reserves"][1]);
    v.to_string()
}

#[test]
fn embeds_the_mainnet_pool_wasm() {
    assert_eq!(
        sha256(blend_contract_sdk::pool::WASM),
        "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e",
    );
    assert!(build(TESTNET, &options()).unwrap().subject.same_contract);
}

#[test]
fn control_liquidation_makes_everyone_whole() {
    let r = build(TESTNET, &options()).unwrap();
    let o = outcome(&r, Event::Control);
    assert_eq!(o.failures, []);
    assert!(o.extra_borrow.accepted);
    let l = &o.careful_liquidator;
    assert_eq!(l.filled_after_ledgers, 200);
    assert!(l.profit() > 0);
    assert_eq!(l.bad_debt(), 0);
    assert_eq!(l.lender.owed, l.lender.withdrawn);
    assert_eq!(l.collateral_holder.owed, l.collateral_holder.withdrawn);
}

#[test]
fn frozen_pool_keeps_lending_and_the_debt_goes_bad() {
    let r = build(TESTNET, &options()).unwrap();
    let o = outcome(&r, Event::FreezePool);
    assert_eq!(o.failures, [Failure::BorrowAcceptedAfterEvent, Failure::LiquidatorCannotExit, Failure::BadDebt]);
    assert_eq!(o.trusting_liquidator.withdraw_error.as_deref(), Some("Error(Contract, #11)"));
    assert!(o.trusting_liquidator.profit() < 0);
    // Ninguém paga por uma garantia travada: o leilão vai até o lance zero.
    assert_eq!(o.careful_liquidator.filled_after_ledgers, 400);
    assert!(o.careful_liquidator.bad_debt() > 0);
}

#[test]
fn clawback_leaves_a_hole_that_the_books_do_not_show() {
    let r = build(TESTNET, &options()).unwrap();
    let o = outcome(&r, Event::ClawbackPool);
    assert_eq!(o.failures, [
        Failure::BooksOverstateCollateral, Failure::BorrowAcceptedAfterEvent,
        Failure::LiquidatorCannotExit, Failure::BadDebt,
    ]);
    assert_eq!(o.books.gap, r.test.borrower_collateral);
    // O liquidante leva o que sobrou, que era de quem só tinha depositado.
    assert!(o.careful_liquidator.profit() >= 0);
    assert_eq!(o.careful_liquidator.collateral_holder.withdrawn, "0.0000000");
}

#[test]
fn unauthorized_liquidator_cannot_exit_an_intact_pool() {
    let r = build(TESTNET, &options()).unwrap();
    let o = outcome(&r, Event::UnauthorizedLiquidator);
    assert_eq!(o.failures, [Failure::LiquidatorCannotExit, Failure::BadDebt]);
    assert_eq!(o.books.gap, "0.0000000");
    let holder = &o.careful_liquidator.collateral_holder;
    assert_eq!(holder.owed, holder.withdrawn);
}

#[test]
fn issuer_without_powers_skips_the_scenarios() {
    let json = edited(|r| {
        r["powers"] = serde_json::json!({"authRequired": false, "authRevocable": false, "clawbackEnabled": false});
        r["poolBalance"]["clawback"] = false.into();
    });
    let reasons: Vec<_> = build(&json, &options()).unwrap().scenarios.iter().map(|s| s.reason).collect();
    assert_eq!(reasons, [
        None, Some(Skip::IssuerCannotFreeze), Some(Skip::BalanceCannotBeClawedBack), Some(Skip::AnyoneCanHold),
    ]);
}

#[test]
fn balance_older_than_the_flag_cannot_be_clawed_back() {
    let json = edited(|r| r["poolBalance"]["clawback"] = false.into());
    let r = build(&json, &options()).unwrap();
    assert!(r.test.clawback_on_new_balances);
    assert_eq!(r.test.clawback_on_current_balance, Some(false));
    assert!(!r.scenarios.iter().find(|s| s.event == Event::ClawbackPool).unwrap().applies);
}

#[test]
fn asset_that_requires_authorization_runs_every_scenario() {
    let json = edited(|r| r["powers"]["authRequired"] = true.into());
    let r = build(&json, &options()).unwrap();
    assert!(r.scenarios.iter().all(|s| s.applies));
    assert_eq!(outcome(&r, Event::Control).failures, []);
}

/// Sem poder de revogar, o emissor ainda decide quem recebe o ativo.
#[test]
fn liquidator_never_approved_cannot_exit() {
    let json = edited(|r| {
        r["powers"] = serde_json::json!({"authRequired": true, "authRevocable": false, "clawbackEnabled": false});
        r["poolBalance"]["clawback"] = false.into();
    });
    let r = build(&json, &options()).unwrap();
    assert_eq!(outcome(&r, Event::Control).failures, []);
    let o = outcome(&r, Event::UnauthorizedLiquidator);
    assert_eq!(o.failures, [Failure::LiquidatorCannotExit, Failure::BadDebt]);
    assert_eq!(o.trusting_liquidator.withdraw_error.as_deref(), Some("Error(Contract, #11)"));
    let skipped: Vec<_> = r.scenarios.iter().filter_map(|s| s.reason).collect();
    assert_eq!(skipped, [Skip::IssuerCannotFreeze, Skip::BalanceCannotBeClawedBack]);
}

#[test]
fn same_input_gives_the_same_bytes() {
    let json = || serde_json::to_string(&build(TESTNET, &options()).unwrap()).unwrap();
    assert_eq!(json(), json());
}

/// Configuração com um token que não está no pool, como `reader/` a escreve.
fn with_candidate(change: impl Fn(&mut serde_json::Value)) -> String {
    let mut v: serde_json::Value = serde_json::from_str(TESTNET).unwrap();
    let mut candidate = v["reserves"][1].clone();
    candidate["asset"] = "CANDIDATE".into();
    candidate["code"] = "NEWRWA".into();
    candidate["candidate"] = true.into();
    candidate["price"] = "25000000".into();
    candidate["poolBalance"] = serde_json::Value::Null;
    candidate["config"]["c_factor"] = 0.into();
    candidate["config"]["l_factor"] = 0.into();
    change(&mut candidate);
    v["reserves"].as_array_mut().unwrap().push(candidate);
    v.to_string()
}

#[test]
fn tests_a_token_before_the_pool_lists_it() {
    let listing = || Options { asset: "NEWRWA".into(), c_factor: Some(7_500_000), ..options() };
    let r = build(&with_candidate(|_| {}), &listing()).unwrap();
    assert_eq!(r.test.adjustments, [
        Adjustment::TokenNotInPool { asset: "NEWRWA".into(), price_usd: "2.5000000".into() },
    ]);
    assert_eq!(r.test.clawback_on_current_balance, None);
    assert_eq!(outcome(&r, Event::Control).failures, []);
    // O pool nunca teve o token, então o saldo dele nascerá com a marca de confisco.
    for event in [Event::FreezePool, Event::ClawbackPool, Event::UnauthorizedLiquidator] {
        assert!(outcome(&r, event).failures.contains(&Failure::BadDebt), "{event:?}");
    }

    let harmless = with_candidate(|c| {
        c["powers"] = serde_json::json!({"authRequired": false, "authRevocable": false, "clawbackEnabled": false});
    });
    let r = build(&harmless, &listing()).unwrap();
    assert_eq!(r.scenarios.iter().filter(|s| s.applies).count(), 1);

    // O fator de garantia é a decisão em teste, então não tem valor padrão.
    let refused = build(&with_candidate(|_| {}), &Options { c_factor: None, ..listing() }).err();
    assert_eq!(refused, Some(Refusal::NotCollateral { asset: "NEWRWA".into() }));
}

#[test]
fn refuses_what_it_cannot_simulate() {
    let refusal = |json: &str, o: Options| build(json, &o).err().expect("devia recusar");
    let zero = edited(|r| r["config"]["c_factor"] = 0.into());
    assert_eq!(refusal(&zero, options()), Refusal::NotCollateral { asset: "RWATEST".into() });
    assert!(build(&zero, &Options { c_factor: Some(7_500_000), ..options() }).is_ok());
    let capped = edited(|r| r["config"]["supply_cap"] = "10000000".into());
    assert!(matches!(refusal(&capped, options()), Refusal::AboveSupplyCap { .. }));
    let unpriced = edited(|r| r["price"] = serde_json::Value::Null);
    assert_eq!(refusal(&unpriced, options()), Refusal::NoPrice { asset: "RWATEST".into() });
    assert!(matches!(refusal(TESTNET, Options { asset: "NADA".into(), ..options() }), Refusal::AssetNotInPool { .. }));
    assert_eq!(refusal(TESTNET, Options { debt: "RWATEST".into(), ..options() }), Refusal::SameAsset);
}

/// A regra do protocolo em que o teste acima se apoia.
#[test]
fn turning_the_flag_on_later_does_not_reach_old_balances() {
    use soroban_sdk::{testutils::{Address as _, EnvTestConfig, IssuerFlags}, token::StellarAssetClient, Address, Env};
    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.mock_all_auths();
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = StellarAssetClient::new(&env, &sac.address());
    let (old, new) = (Address::generate(&env), Address::generate(&env));
    token.mint(&old, &100);
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    sac.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
    token.mint(&old, &100);
    token.mint(&new, &100);
    assert!(token.try_clawback(&old, &1).is_err());
    assert!(token.try_clawback(&new, &1).is_ok());
}

fn worst_loss(size_usd: u64) -> f64 {
    let r = build(TESTNET, &Options { size_usd, ..options() }).unwrap();
    r.scenarios.iter().filter_map(|s| s.outcome.as_ref())
        .map(|o| o.careful_liquidator.bad_debt_usd.parse().unwrap()).fold(0.0, f64::max)
}

#[test]
fn suggested_cap_is_the_largest_that_fits_in_the_backstop() {
    let cap = suggest(TESTNET, &options()).unwrap();
    let Suggestion::Limit { size_usd, tokens, worst_loss_usd } = cap.suggestion else { panic!("{:?}", cap.suggestion) };
    let backstop: f64 = cap.backstop_available_usd.parse().unwrap();
    assert_eq!(worst_loss_usd.parse::<f64>().unwrap(), worst_loss(size_usd));
    assert!(worst_loss(size_usd) <= backstop);
    assert!(worst_loss(size_usd + size_usd / 1000) > backstop);
    // O token vale US$ 0,10.
    assert_eq!(tokens, format!("{}.0000000", size_usd * 10));
}

#[test]
fn suggested_cap_does_not_depend_on_the_size_tested() {
    let of = |size_usd| suggest(TESTNET, &Options { size_usd, ..options() }).unwrap().suggestion;
    let sizes = [1_000, 50_000_000].map(|s| match of(s) {
        Suggestion::Limit { size_usd, .. } => size_usd as f64,
        other => panic!("{other:?}"),
    });
    assert!((sizes[0] / sizes[1] - 1.0).abs() < 0.001, "{sizes:?}");
}

#[test]
fn suggested_cap_follows_the_pool() {
    let pool = |change: &dyn Fn(&mut serde_json::Value)| {
        let mut v: serde_json::Value = serde_json::from_str(TESTNET).unwrap();
        change(&mut v);
        suggest(&v.to_string(), &options()).unwrap()
    };
    let size = |s: Suggestion| match s {
        Suggestion::Limit { size_usd, .. } => size_usd,
        other => panic!("{other:?}"),
    };
    // Quem já pediu para sair do fundo não conta.
    let half = size(pool(&|v| v["backstopQueuedPct"] = 0.5.into()).suggestion);
    assert!(size(pool(&|_| {}).suggestion).abs_diff(half * 2) <= 200);

    assert_eq!(pool(&|v| v["backstopUsdc"] = "0".into()).suggestion, Suggestion::NoSafeSize);
    let capped = pool(&|v| v["reserves"][1]["config"]["supply_cap"] = "11000000000000".into());
    assert!(matches!(capped.suggestion, Suggestion::CurrentCapIsEnough { size_usd: 110_000, .. }), "{:?}", capped.suggestion);
    let harmless = pool(&|v| {
        v["reserves"][1]["powers"] = serde_json::json!({"authRequired": false, "authRevocable": false, "clawbackEnabled": false});
        v["reserves"][1]["poolBalance"]["clawback"] = false.into();
    });
    assert_eq!(harmless.suggestion, Suggestion::NotNeeded);
}
