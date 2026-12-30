use clap::Parser;
use simulado_engine::{cap::{self, MAX_SIZE_USD, MIN_SIZE_USD}, plan::Options, refusal::Refusal, report};

/// Freeze Drill: simulates issuer freeze and clawback on a copy of a Blend v2 pool.
#[derive(Parser)]
#[command(version)]
struct Args {
    /// Pool config, produced by `reader/`
    config: std::path::PathBuf,
    /// Collateral under test: code or contract address
    #[arg(long)]
    asset: String,
    /// Borrowed asset
    #[arg(long, default_value = "USDC")]
    debt: String,
    /// Total collateral deposited, in dollars
    #[arg(long, default_value_t = 100_000, value_parser = clap::value_parser!(u64).range(MIN_SIZE_USD..=MAX_SIZE_USD))]
    size_usd: u64,
    /// Proposed collateral factor, from 0 to 1. Defaults to the pool's
    #[arg(long, value_parser = factor)]
    c_factor: Option<u32>,
    /// Print the largest deposit whose worst case fits in the pool's backstop, instead of the report
    #[arg(long)]
    suggest_cap: bool,
    /// Print refusals as JSON, for the web page
    #[arg(long)]
    json_errors: bool,
}

fn factor(s: &str) -> Result<u32, String> {
    match s.parse::<f64>() {
        Ok(v) if v > 0.0 && v <= 1.0 => Ok((v * 1e7).round() as u32),
        _ => Err("use a number above 0 and up to 1".into()),
    }
}

fn main() {
    let a = Args::parse();
    let run = || -> Result<String, Refusal> {
        let unreadable = |detail| Refusal::UnreadableConfig { detail };
        let config = std::fs::read_to_string(&a.config)
            .map_err(|e| unreadable(format!("{}: {e}", a.config.display())))?;
        let options = Options { asset: a.asset, debt: a.debt, size_usd: a.size_usd, c_factor: a.c_factor };
        let json = if a.suggest_cap {
            serde_json::to_string_pretty(&cap::suggest(&config, &options)?)
        } else {
            serde_json::to_string_pretty(&report::build(&config, &options)?)
        };
        Ok(json.expect("a saída só tem texto, números e listas"))
    };
    match run() {
        Ok(json) => println!("{json}"),
        Err(e) => {
            if a.json_errors {
                eprintln!("{}", serde_json::to_string(&e).expect("a recusa só tem texto e números"));
            } else {
                eprintln!("error: {e}");
            }
            std::process::exit(1);
        }
    }
}
