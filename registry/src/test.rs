extern crate std;
use super::*;
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Events as _, EnvTestConfig, Ledger as _},
    Env,
};

struct Setup { env: Env, client: RegistryClient<'static>, author: Address, hash: BytesN<32>, report: Report }

fn setup() -> Setup {
    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.ledger().with_mut(|l| {
        l.sequence_number = 500;
        l.timestamp = 1_800_000_000;
        l.max_entry_ttl = 200 * DAY;
    });
    let client = RegistryClient::new(&env, &env.register(Registry, ()));
    let report = Report {
        pool: Address::generate(&env),
        asset: Address::generate(&env),
        config_hash: BytesN::from_array(&env, &[2; 32]),
        engine: String::from_str(&env, "simulado-engine/0.1.0"),
    };
    Setup { author: Address::generate(&env), hash: BytesN::from_array(&env, &[1; 32]), client, report, env }
}

#[test]
fn stores_the_report_with_the_ledger_time() {
    let s = setup();
    s.env.mock_all_auths();
    assert_eq!(s.client.get(&s.author, &s.hash), None);
    let record = s.client.publish(&s.author, &s.hash, &s.report);
    assert_eq!(s.env.events().all().events().len(), 1);
    assert_eq!(record, Record { report: s.report.clone(), ledger: 500, timestamp: 1_800_000_000 });
    assert_eq!(s.client.get(&s.author, &s.hash), Some(record));
}

#[test]
fn only_the_author_can_sign_for_the_author() {
    let s = setup();
    assert!(s.client.try_publish(&s.author, &s.hash, &s.report).is_err());
    assert_eq!(s.client.get(&s.author, &s.hash), None);
}

#[test]
fn a_record_is_never_overwritten() {
    let s = setup();
    s.env.mock_all_auths();
    let first = s.client.publish(&s.author, &s.hash, &s.report);
    s.env.ledger().set_sequence_number(600);
    let other = Report { pool: Address::generate(&s.env), ..s.report.clone() };
    assert_eq!(s.client.try_publish(&s.author, &s.hash, &other), Err(Ok(Error::AlreadyPublished)));
    assert_eq!(s.client.get(&s.author, &s.hash), Some(first));
}

#[test]
fn copying_a_hash_first_does_not_block_the_real_author() {
    let s = setup();
    s.env.mock_all_auths();
    let copycat = Address::generate(&s.env);
    s.client.publish(&copycat, &s.hash, &s.report);
    s.client.publish(&s.author, &s.hash, &s.report);
    assert!(s.client.get(&s.author, &s.hash).is_some());
}

#[test]
fn rejects_an_empty_or_huge_engine_name() {
    let s = setup();
    s.env.mock_all_auths();
    for name in ["", &"x".repeat(65)] {
        let report = Report { engine: String::from_str(&s.env, name), ..s.report.clone() };
        assert_eq!(s.client.try_publish(&s.author, &s.hash, &report), Err(Ok(Error::InvalidEngine)));
    }
}

#[test]
fn anyone_can_renew_an_existing_record() {
    let s = setup();
    s.env.mock_all_auths();
    assert!(!s.client.renew(&s.author, &s.hash));
    s.client.publish(&s.author, &s.hash, &s.report);
    s.env.set_auths(&[]);
    s.env.ledger().with_mut(|l| l.sequence_number += 100 * DAY);
    assert!(s.client.renew(&s.author, &s.hash));
    let key = Key::Record(s.author.clone(), s.hash.clone());
    let ttl = s.env.as_contract(&s.client.address, || s.env.storage().persistent().get_ttl(&key));
    assert_eq!(ttl, KEEP);
}
