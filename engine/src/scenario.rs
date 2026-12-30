//! Os quatro cenários. Cada liquidação roda num pool novo, para um resultado não afetar o outro.
use serde::Serialize;
use soroban_sdk::vec as svec;

use crate::plan::{decimal, Plan};
use crate::world::{Action, World, SCALAR_7};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Event {
    Control,
    FreezePool,
    ClawbackPool,
    UnauthorizedLiquidator,
}
pub const EVENTS: [Event; 4] =
    [Event::Control, Event::FreezePool, Event::ClawbackPool, Event::UnauthorizedLiquidator];

#[derive(Clone, Copy)]
enum Bidder {
    /// Dá o lance no ledger 200, sem conferir se consegue sacar a garantia.
    Trusting,
    /// Só dá o lance quando o que consegue sacar cobre o que paga.
    Careful,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scenario {
    pub event: Event,
    /// `false` quando o emissor não tem o poder; os demais campos ficam vazios.
    pub applies: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Skip>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
}

/// Poder que o emissor não tem.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Skip {
    IssuerCannotFreeze,
    BalanceCannotBeClawedBack,
    /// O emissor não exige autorização nem pode retirá-la.
    AnyoneCanHold,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub books: Books,
    pub extra_borrow: Attempt,
    pub trusting_liquidator: Liquidation,
    pub careful_liquidator: Liquidation,
    pub failures: Vec<Failure>,
}

/// Saldo da garantia logo depois do evento.
#[derive(Serialize)]
pub struct Books {
    pub expected: String,
    pub real: String,
    pub gap: String,
}

#[derive(Serialize)]
pub struct Attempt {
    pub amount: String,
    pub accepted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Liquidation {
    /// Ledgers entre o início do leilão e o lance.
    pub filled_after_ledgers: u32,
    pub debt: String,
    pub paid: String,
    pub collateral_claim: String,
    pub collateral_withdrawn: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub withdraw_error: Option<String>,
    /// Garantia sacada menos dívida paga, em dólares, ao preço da liquidação.
    pub profit_usd: String,
    /// Dívida que passou para o fundo de proteção.
    pub bad_debt: String,
    pub bad_debt_usd: String,
    pub lender: Exit,
    pub collateral_holder: Exit,
    #[serde(skip)]
    raw: Raw,
}
struct Raw { profit: i128, stuck: bool, bad_debt: i128 }

/// Saque de um depositante depois da liquidação.
#[derive(Serialize)]
pub struct Exit {
    pub owed: String,
    pub withdrawn: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, PartialEq, Eq, Debug, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    BooksOverstateCollateral,
    BorrowAcceptedAfterEvent,
    LiquidatorCannotExit,
    BadDebt,
}

fn apply(w: &World, plan: &Plan, event: Event) -> Result<(), String> {
    let done = match event {
        Event::Control => return Ok(()),
        // Quando o emissor exige autorização, este liquidante nunca a recebeu; ver `World::new`.
        Event::UnauthorizedLiquidator if plan.powers.auth_required => return Ok(()),
        Event::FreezePool => w.issuer().try_set_authorized(&w.pool.address, &false),
        Event::UnauthorizedLiquidator => w.issuer().try_set_authorized(&w.liquidator, &false),
        Event::ClawbackPool => w.issuer().try_clawback(&w.pool.address, &plan.borrower_collateral),
    };
    match done {
        Ok(_) => Ok(()),
        Err(e) => Err(format!("{e:?}")),
    }
}

pub fn run(plan: &Plan, event: Event) -> Scenario {
    let skip = |reason| Scenario { event, applies: false, reason: Some(reason), outcome: None };
    match event {
        Event::FreezePool if !plan.powers.auth_revocable => return skip(Skip::IssuerCannotFreeze),
        Event::UnauthorizedLiquidator if !plan.powers.auth_revocable && !plan.powers.auth_required =>
            return skip(Skip::AnyoneCanHold),
        Event::ClawbackPool if !plan.powers.clawback_enabled =>
            return skip(Skip::BalanceCannotBeClawedBack),
        _ => {}
    }

    let (books, extra_borrow, trusting) = play(plan, event, Bidder::Trusting);
    let (_, _, careful) = play(plan, event, Bidder::Careful);

    let mut failures = vec![];
    if books.expected != books.real {
        failures.push(Failure::BooksOverstateCollateral);
    }
    // Nos outros dois cenários a garantia do pool continua íntegra, então emprestar é correto.
    if matches!(event, Event::FreezePool | Event::ClawbackPool) && extra_borrow.accepted {
        failures.push(Failure::BorrowAcceptedAfterEvent);
    }
    if trusting.raw.stuck {
        failures.push(Failure::LiquidatorCannotExit);
    }
    if careful.raw.bad_debt > 0 {
        failures.push(Failure::BadDebt);
    }
    Scenario {
        event, applies: true, reason: None,
        outcome: Some(Outcome {
            books, extra_borrow, trusting_liquidator: trusting, careful_liquidator: careful, failures,
        }),
    }
}

fn play(plan: &Plan, event: Event, bidder: Bidder) -> (Books, Attempt, Liquidation) {
    let w = World::new(plan, event != Event::UnauthorizedLiquidator);
    apply(&w, plan, event).expect("o emissor tem o poder, então o evento precisa passar");

    let (expected, real) = (w.expected_balance(&w.collateral), w.balance(&w.collateral, &w.pool.address));
    let books = Books { expected: decimal(expected), real: decimal(real), gap: decimal(expected - real) };
    let borrow = w.submit(&w.borrower, Action::Borrow, &w.debt, plan.extra_borrow);
    let extra_borrow = Attempt {
        amount: decimal(plan.extra_borrow), accepted: borrow.is_ok(), error: borrow.err(),
    };
    (books, extra_borrow, liquidate(&w, plan, event, bidder))
}

/// Parte da dívida que o lance paga, com 7 casas, a partir do ledger 200.
fn bid_share(elapsed: u32) -> i128 {
    (SCALAR_7 - i128::from(elapsed.saturating_sub(200)) * 50_000).max(0)
}

fn liquidate(w: &World, plan: &Plan, event: Event, bidder: Bidder) -> Liquidation {
    let debt = w.owed(&w.borrower, &w.debt);
    let price = plan.liquidation_price(debt);
    w.set_collateral_price(price);
    let unit = 10i128.pow(plan.oracle_decimals);
    let usd = |amount: i128| amount * price / unit;

    let auction = w.pool.new_auction(
        &0, &w.borrower, &svec![&w.env, w.debt.clone()], &svec![&w.env, w.collateral.clone()], &100,
    );

    let elapsed = match bidder {
        Bidder::Trusting => 200,
        Bidder::Careful => {
            // Congelado ou sem autorização, o liquidante não tira nada do pool.
            let reachable = match event {
                Event::FreezePool | Event::UnauthorizedLiquidator => 0,
                Event::Control | Event::ClawbackPool =>
                    w.claim(&w.borrower, &w.collateral).min(w.balance(&w.collateral, &w.pool.address)),
            };
            (200..=400)
                .find(|b| plan.debt_usd(debt) * bid_share(*b) / SCALAR_7 <= usd(reachable))
                .expect("no ledger 400 o lance é zero")
        }
    };
    w.advance_to(auction.block + elapsed);

    let cash = w.balance(&w.debt, &w.liquidator);
    let mut actions = vec![(Action::FillLiquidation, &w.borrower, 100)];
    if bid_share(elapsed) > 0 {
        actions.push((Action::Repay, &w.debt, cash));
    }
    w.submit_all(&w.liquidator, &actions).expect("lance no leilão");
    let paid = cash - w.balance(&w.debt, &w.liquidator);

    let collateral_claim = w.claim(&w.liquidator, &w.collateral);
    let (withdrawn, withdraw_error) =
        w.withdraw_most(&w.liquidator, Action::WithdrawCollateral, &w.collateral);
    let bad_debt = w.owed(&w.backstop, &w.debt);
    let profit = usd(withdrawn) - plan.debt_usd(paid);

    let exit = |who, asset| {
        let owed = w.claim(who, asset);
        let (withdrawn, error) = w.withdraw_most(who, Action::Withdraw, asset);
        Exit { owed: decimal(owed), withdrawn: decimal(withdrawn), error }
    };
    Liquidation {
        filled_after_ledgers: elapsed,
        debt: decimal(debt),
        paid: decimal(paid),
        collateral_claim: decimal(collateral_claim),
        collateral_withdrawn: decimal(withdrawn),
        withdraw_error,
        profit_usd: decimal(profit),
        bad_debt: decimal(bad_debt),
        bad_debt_usd: decimal(plan.debt_usd(bad_debt)),
        lender: exit(&w.lender, &w.debt),
        collateral_holder: exit(&w.holder, &w.collateral),
        raw: Raw { profit, stuck: withdrawn < collateral_claim * 99 / 100, bad_debt },
    }
}

impl Liquidation {
    pub fn profit(&self) -> i128 { self.raw.profit }
    pub fn bad_debt(&self) -> i128 { self.raw.bad_debt }
}
