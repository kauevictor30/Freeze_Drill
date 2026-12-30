//! O maior depósito em que o pior caso do teste ainda cabe no fundo de proteção do pool.
use serde::Serialize;

use crate::config::Pool;
use crate::plan::{decimal, Options, Plan};
use crate::refusal::Refusal;
use crate::report::{parse, sha256, simulate};
use crate::world::SCALAR_7;

pub const MIN_SIZE_USD: u64 = 100;
pub const MAX_SIZE_USD: u64 = 1_000_000_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cap {
    pub schema: u32,
    pub engine: &'static str,
    pub config_sha256: String,
    pub collateral: String,
    pub debt: String,
    pub c_factor: String,
    /// Fundo de proteção sem a parte que já está na fila de saída.
    pub backstop_available_usd: String,
    pub suggestion: Suggestion,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Suggestion {
    /// Nenhum cenário deixa dívida sem pagar.
    NotNeeded,
    /// Nem o menor teste possível cabe no fundo.
    NoSafeSize,
    /// O teto que o pool já tem é menor que o sugerido.
    CurrentCapIsEnough { size_usd: u64, tokens: String, worst_loss_usd: String },
    /// Confirmado por uma segunda simulação com esse valor.
    Limit { size_usd: u64, tokens: String, worst_loss_usd: String },
}

fn worst_loss(pool: &Pool, options: &Options) -> Result<(Plan, i128), Refusal> {
    let (plan, _) = Plan::new(pool, options)?;
    let worst = simulate(&plan)?.iter()
        .filter_map(|s| s.outcome.as_ref())
        .map(|o| plan.debt_usd(o.careful_liquidator.bad_debt()))
        .max().unwrap_or(0);
    Ok((plan, worst))
}

pub fn suggest(config_json: &str, options: &Options) -> Result<Cap, Refusal> {
    let pool = parse(config_json)?;
    let (plan, worst) = worst_loss(&pool, options)?;
    let queued = (pool.backstop_queued_pct * 1e7).round() as i128;
    let available = pool.backstop_usdc * (SCALAR_7 - queued) / SCALAR_7;
    Ok(Cap {
        schema: 1,
        engine: concat!("simulado-engine/", env!("CARGO_PKG_VERSION")),
        config_sha256: sha256(config_json.as_bytes()),
        collateral: options.asset.clone(),
        debt: options.debt.clone(),
        c_factor: decimal(plan.collateral_config.c_factor.into()),
        backstop_available_usd: decimal(available),
        suggestion: if worst == 0 { Suggestion::NotNeeded } else { search(&pool, options, &plan, worst, available)? },
    })
}

fn search(pool: &Pool, options: &Options, plan: &Plan, worst: i128, available: i128) -> Result<Suggestion, Refusal> {
    let unit = 10i128.pow(plan.oracle_decimals);
    // O prejuízo cresce na mesma proporção do depósito.
    let fits = i128::from(options.size_usd) * available / worst;
    let current = plan.collateral_config.supply_cap.saturating_mul(plan.collateral_price) / unit / SCALAR_7;
    let limited = current < fits;
    let mut size = fits.min(current).min(MAX_SIZE_USD.into());
    while size >= i128::from(MIN_SIZE_USD) {
        let size_usd = size as u64;
        let (_, loss) = worst_loss(pool, &Options { asset: options.asset.clone(), debt: options.debt.clone(), size_usd, ..*options })?;
        if loss <= available {
            let tokens = decimal(size * SCALAR_7 * unit / plan.collateral_price);
            let worst_loss_usd = decimal(loss);
            return Ok(if limited {
                Suggestion::CurrentCapIsEnough { size_usd, tokens, worst_loss_usd }
            } else {
                Suggestion::Limit { size_usd, tokens, worst_loss_usd }
            });
        }
        // Só o arredondamento chega aqui.
        size = size * 999 / 1000;
    }
    Ok(Suggestion::NoSafeSize)
}
