# 1. Testnet only

- **Status:** accepted
- **Date:** 2026-12-29

## Context

Freeze Drill needs an issuer that freezes and claws back tokens, a pool that lends against them, and liquidations that fail. On testnet we can cause all of that with accounts we control and worthless tokens. On mainnet it would put real money at risk, and a report that names a real pool affects people who did not ask for it.

The pool contract is the same in both places: the wasm the engine embeds, and our testnet pools run, has the hash of the Blend v2 mainnet pools we read on 2026-12-24.

## Decision

Everything we deploy, run, test and show is on testnet. We do not send mainnet transactions, and we do not publish reports about mainnet pools.

The reader and the page use testnet by default. They can still read a mainnet pool, because that only needs public data, but the option is marked as experimental: no test of ours covers it.

## Consequences

- Every claim can be checked on testnet, with the transactions linked in the README.
- We have no report from a real pool. Whether pool managers would use this is still an open question.
- The report from a mainnet pool ([#6](https://github.com/Dione-b/freeze-drill/issues/6)) is out of scope.
- A testnet reset erases the evidence on the network. The recorded steps stay in [`testnet/deployments/`](../../testnet/deployments).
