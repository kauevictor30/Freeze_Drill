//! Por que o motor recusa um teste. O terminal mostra o texto em inglês; a página traduz pelo código.
use serde::Serialize;
use std::fmt;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum Refusal {
    UnreadableConfig { detail: String },
    UnknownSchema { schema: u32 },
    AmbiguousAsset { asset: String },
    AssetNotInPool { asset: String, options: String },
    NoPrice { asset: String },
    SameAsset,
    NoClassicIssuer { asset: String },
    UnsupportedDecimals { asset: String, decimals: u32 },
    NotCollateral { asset: String },
    NotBorrowable { asset: String },
    FactorsTooHigh,
    AboveSupplyCap { asset: String, amount: String, cap: String },
    ScenarioStopped,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        use Refusal::*;
        match self {
            UnreadableConfig { detail } => write!(f, "cannot read the pool config: {detail}"),
            UnknownSchema { schema } => write!(f, "unknown config format {schema}"),
            AmbiguousAsset { asset } => write!(f, "the pool has more than one {asset}; use the contract address"),
            AssetNotInPool { asset, options } => write!(f, "{asset} is not in the pool; options: {options}. To test a token before listing it, read the pool with --candidate"),
            NoPrice { asset } => write!(f, "the pool's oracle has no price for {asset}"),
            SameAsset => write!(f, "the collateral and the borrowed asset must be different"),
            NoClassicIssuer { asset } => write!(f, "{asset} has no classic issuer, so there is no freeze or clawback to simulate"),
            UnsupportedDecimals { asset, decimals } =>
                write!(f, "{asset} has {decimals} decimals; the engine only covers classic assets, which have 7"),
            NotCollateral { asset } =>
                write!(f, "{asset} does not count as collateral in this pool (factor 0). To test a listing, use --c-factor 0.75"),
            NotBorrowable { asset } => write!(f, "{asset} cannot be borrowed from this pool"),
            FactorsTooHigh => write!(f, "the two factors multiplied exceed 98%, which leaves no margin for a liquidation that covers the debt"),
            AboveSupplyCap { asset, amount, cap } =>
                write!(f, "the test would deposit {amount} {asset}, above the cap of {cap}; use a smaller --size-usd"),
            ScenarioStopped => write!(f, "a scenario stopped halfway; see the message above"),
        }
    }
}
