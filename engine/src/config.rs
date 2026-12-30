//! Configuração de um pool, no formato que `reader/` produz.
use blend_contract_sdk::pool::ReserveConfig;
use serde::{de::Error as _, Deserialize, Deserializer};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pool {
    pub schema: u32,
    pub network: String,
    pub pool: String,
    pub name: String,
    pub ledger: u32,
    pub pool_wasm: String,
    pub status: u32,
    pub oracle_decimals: u32,
    pub backstop_take_rate: u32,
    pub max_positions: u32,
    #[serde(deserialize_with = "int")]
    pub min_collateral: i128,
    #[serde(deserialize_with = "int")]
    pub backstop_usdc: i128,
    /// Parte do fundo de proteção que já pediu para sair, de 0 a 1.
    #[serde(default)]
    pub backstop_queued_pct: f64,
    pub reserves: Vec<Reserve>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reserve {
    pub asset: String,
    pub code: String,
    pub issuer: Option<String>,
    pub native: bool,
    /// Ainda não está no pool: `reader/` o acrescentou para o teste.
    #[serde(default)]
    pub candidate: bool,
    pub powers: Option<Powers>,
    #[serde(deserialize_with = "optional_int")]
    pub price: Option<i128>,
    pub config: Config,
    pub pool_balance: Option<Balance>,
}

#[derive(Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "camelCase")]
pub struct Powers {
    pub auth_required: bool,
    pub auth_revocable: bool,
    pub clawback_enabled: bool,
}

#[derive(Deserialize)]
pub struct Balance {
    pub clawback: bool,
}

#[derive(Deserialize, Clone)]
pub struct Config {
    pub decimals: u32,
    pub c_factor: u32,
    pub l_factor: u32,
    pub util: u32,
    pub max_util: u32,
    pub r_base: u32,
    pub r_one: u32,
    pub r_two: u32,
    pub r_three: u32,
    pub reactivity: u32,
    #[serde(deserialize_with = "int")]
    pub supply_cap: i128,
    pub enabled: bool,
}

impl Reserve {
    /// Poderes que valem para o saldo do pool. A marca de confisco é gravada quando o saldo
    /// nasce, então um saldo antigo pode não ter a que o emissor ligou depois.
    pub fn effective_powers(&self) -> Powers {
        let issuer = self.powers.unwrap_or_default();
        let clawback_enabled = self.pool_balance.as_ref().map_or(issuer.clawback_enabled, |b| b.clawback);
        Powers { clawback_enabled, ..issuer }
    }
}

impl From<&Config> for ReserveConfig {
    fn from(c: &Config) -> Self {
        ReserveConfig {
            index: 0,
            decimals: c.decimals,
            c_factor: c.c_factor,
            l_factor: c.l_factor,
            util: c.util,
            max_util: c.max_util,
            r_base: c.r_base,
            r_one: c.r_one,
            r_two: c.r_two,
            r_three: c.r_three,
            reactivity: c.reactivity,
            supply_cap: c.supply_cap,
            enabled: c.enabled,
        }
    }
}

// Inteiros de 128 bits viajam como texto no JSON.
fn int<'de, D: Deserializer<'de>>(d: D) -> Result<i128, D::Error> {
    String::deserialize(d)?.parse().map_err(D::Error::custom)
}
fn optional_int<'de, D: Deserializer<'de>>(d: D) -> Result<Option<i128>, D::Error> {
    Option::<String>::deserialize(d)?.map(|s| s.parse().map_err(D::Error::custom)).transpose()
}
