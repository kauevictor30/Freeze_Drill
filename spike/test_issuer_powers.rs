#![cfg(test)]
use pool::{Request, RequestType as R};
use soroban_sdk::{testutils::Address as _, token::StellarAssetClient, vec, Address};
use test_suites::{create_fixture_with_data, test_fixture::{TestFixture, TokenIndex as T, SCALAR_7}};
const S6: i128 = 1_000_000;

struct W<'a> { f: TestFixture<'a>, sam: Address, liq: Address }
fn world<'a>() -> W<'a> {
    let f = create_fixture_with_data(false);
    let frodo = f.users[0].clone();
    let sam = Address::generate(&f.env);
    let liq = Address::generate(&f.env);
    f.tokens[T::XLM].mint(&sam, &(200_000 * SCALAR_7)); // "RWA" a $0,10
    f.tokens[T::STABLE].mint(&liq, &(50_000 * S6));
    let w = W { f, sam, liq };
    assert!(sub(&w, &frodo, R::SupplyCollateral, T::STABLE, 30_000 * S6));
    assert!(sub(&w, &w.sam, R::SupplyCollateral, T::XLM, 200_000 * SCALAR_7));
    assert!(sub(&w, &w.sam, R::Borrow, T::STABLE, 10_000 * S6));
    w
}
fn sub(w: &W, who: &Address, r: R, t: T, amount: i128) -> bool {
    let reqs = vec![&w.f.env, Request { request_type: r as u32, address: w.f.tokens[t].address.clone(), amount }];
    let x = w.f.pools[0].pool.try_submit(who, who, who, &reqs);
    if let Err(e) = &x { println!("      erro: {:?}", e); }
    x.is_ok()
}
fn sac<'a>(w: &W<'a>) -> StellarAssetClient<'a> { StellarAssetClient::new(&w.f.env, &w.f.tokens[T::XLM].address) }
fn liquidate(w: &W) {
    w.f.oracle.set_price_stable(&vec![&w.f.env, 2000_0000000, 1_0000000, 0_0600000, 1_0000000]);
    let (st, x) = (w.f.tokens[T::STABLE].address.clone(), w.f.tokens[T::XLM].address.clone());
    let mut pct = 0;
    for p in (1..=100u32).rev() {
        if w.f.pools[0].pool.try_new_auction(&0, &w.sam, &vec![&w.f.env, st.clone()], &vec![&w.f.env, x.clone()], &p).is_ok() { pct = p; break; }
    }
    println!("  leilao criado, pct={pct}");
    assert!(pct > 0);
    w.f.jump_with_sequence(200 * 5 + 5);
    let reqs = vec![&w.f.env,
        Request { request_type: R::FillUserLiquidationAuction as u32, address: w.sam.clone(), amount: 100 },
        Request { request_type: R::Repay as u32, address: st, amount: 20_000 * S6 }];
    let ok = w.f.pools[0].pool.try_submit(&w.liq, &w.liq, &w.liq, &reqs).is_ok();
    println!("  liquidante arremata e paga a divida: {ok}; pagou {} STABLE", (50_000 * S6 - w.f.tokens[T::STABLE].balance(&w.liq)) / S6);
    let got = w.f.pools[0].pool.get_positions(&w.liq).collateral;
    println!("  posicao recebida (bTokens): {:?}", got.values());
    println!("  liquidante saca a garantia: {}", sub(w, &w.liq, R::WithdrawCollateral, T::XLM, 200_000 * SCALAR_7));
    println!("  saldo RWA do liquidante: {}", w.f.tokens[T::XLM].balance(&w.liq) / SCALAR_7);
}
fn state(w: &W, tag: &str) {
    let d = w.f.read_reserve_data(0, T::XLM);
    let supplied = d.b_supply * d.b_rate / 1_000_000_000_000 / SCALAR_7;
    let lent = d.d_supply * d.d_rate / 1_000_000_000_000 / SCALAR_7;
    let real = w.f.tokens[T::XLM].balance(&w.f.pools[0].pool.address) / SCALAR_7;
    println!("  [{tag}] contabil deve ter={} real={} buraco={}", supplied - lent, real, supplied - lent - real);
}
#[test] fn a_controle() { let w = world(); println!("CONTROLE"); state(&w, "inicio"); liquidate(&w); }
#[test] fn b_congelar_pool() {
    let w = world(); println!("CONGELAR POOL");
    sac(&w).set_authorized(&w.f.pools[0].pool.address, &false);
    println!("  devedor toma MAIS emprestado sobre garantia congelada: {}", sub(&w, &w.sam, R::Borrow, T::STABLE, 3_000 * S6));
    println!("  depositante saca RWA: {}", sub(&w, &w.f.users[0].clone(), R::WithdrawCollateral, T::XLM, 1_000 * SCALAR_7));
    liquidate(&w); state(&w, "fim");
}
#[test] fn c_confiscar_do_pool() {
    let w = world(); println!("CONFISCAR 200k DO POOL"); state(&w, "antes");
    sac(&w).clawback(&w.f.pools[0].pool.address, &(200_000 * SCALAR_7)); state(&w, "depois");
    println!("  devedor toma MAIS emprestado sobre garantia inexistente: {}", sub(&w, &w.sam, R::Borrow, T::STABLE, 3_000 * S6));
    liquidate(&w); state(&w, "fim");
}
#[test] fn d_liquidante_nao_autorizado() {
    let w = world(); println!("LIQUIDANTE SEM AUTORIZACAO");
    sac(&w).set_authorized(&w.liq, &false); liquidate(&w);
}
