#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env, String,
};

const DAY: u32 = 17_280;
const KEEP: u32 = 120 * DAY;
const RENEW_BELOW: u32 = 90 * DAY;
const MAX_ENGINE_LEN: u32 = 64;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyPublished = 1,
    InvalidEngine = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Report {
    pub pool: Address,
    pub asset: Address,
    pub config_hash: BytesN<32>,
    pub engine: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Record {
    pub report: Report,
    pub ledger: u32,
    pub timestamp: u64,
}

#[contracttype]
enum Key {
    Record(Address, BytesN<32>),
}

#[contractevent]
pub struct Published {
    #[topic]
    pub pool: Address,
    #[topic]
    pub author: Address,
    pub report_hash: BytesN<32>,
    pub asset: Address,
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    pub fn publish(env: Env, author: Address, report_hash: BytesN<32>, report: Report) -> Result<Record, Error> {
        author.require_auth();
        if report.engine.is_empty() || report.engine.len() > MAX_ENGINE_LEN {
            return Err(Error::InvalidEngine);
        }
        let key = Key::Record(author.clone(), report_hash.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyPublished);
        }
        let record = Record {
            ledger: env.ledger().sequence(),
            timestamp: env.ledger().timestamp(),
            report,
        };
        env.storage().persistent().set(&key, &record);
        Self::keep_alive(&env, &key);
        Published {
            pool: record.report.pool.clone(),
            author,
            report_hash,
            asset: record.report.asset.clone(),
        }
        .publish(&env);
        Ok(record)
    }

    pub fn get(env: Env, author: Address, report_hash: BytesN<32>) -> Option<Record> {
        env.storage().persistent().get(&Key::Record(author, report_hash))
    }

    pub fn renew(env: Env, author: Address, report_hash: BytesN<32>) -> bool {
        let key = Key::Record(author, report_hash);
        let exists = env.storage().persistent().has(&key);
        if exists {
            Self::keep_alive(&env, &key);
        }
        exists
    }
}

impl Registry {
    fn keep_alive(env: &Env, key: &Key) {
        env.storage().persistent().extend_ttl(key, RENEW_BELOW, KEEP);
        env.storage().instance().extend_ttl(RENEW_BELOW, KEEP);
    }
}

#[cfg(test)]
mod test;
