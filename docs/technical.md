# Freeze Drill: technical notes

How the test works, what we have proven, and what we have not. For setup and usage, see the [README](../README.md).

## The flaw

A Blend v2 pool keeps its own books: how much of each token was deposited and borrowed. It does not compare them with the balance it holds in the token contract. When a token's issuer freezes or claws back the pool's balance, the books stay the same, and so does the borrower's limit.

Stellar issuers get these powers from three account flags:

| Flag | Lets the issuer |
|---|---|
| `AUTH_REVOCABLE` | freeze a balance |
| `AUTH_CLAWBACK_ENABLED` | take tokens back from a balance |
| `AUTH_REQUIRED` | approve each account before it can receive the token |

**The clawback mark belongs to the balance.** It is written when the balance is created. If the issuer turns the flag on later, older balances stay out of reach. The reader therefore checks the pool's balance as well as the issuer's flags, and a test in `engine/tests/scenarios.rs` confirms the rule.

## How the simulation works

The engine takes the settings that `reader/` read: collateral factors, interest curve, caps, prices and issuer powers. It deploys Blend's own contracts in a local Soroban environment. The pool wasm has the same hash (`a41fc53d…`) as the mainnet pools we read.

Four participants take part: a lender, a holder who only deposited the token, a borrower and a liquidator. Each scenario runs in a new pool:

1. The borrower deposits collateral and borrows half of what is allowed.
2. The event happens: nothing, a freeze, a clawback, or a liquidator without authorization.
3. The borrower tries to borrow more.
4. The price drops until the position can be liquidated. At that price the collateral still covers the debt, so a healthy pool loses nothing.
5. The liquidation auction runs, and everyone tries to withdraw.

Step 5 runs twice, with two kinds of liquidator:

- **Trusting:** bids at ledger 200 without checking the token. This shows what an unprepared liquidator loses.
- **Careful:** bids only when the collateral that can be withdrawn covers the payment. **The reported bad debt comes from this one**, because a rational liquidator does not pay for collateral that is stuck.

If the issuer requires authorization, the unauthorized liquidator never received it. Otherwise, the issuer revokes it.

### Tokens that are not in the pool yet

`reader/` can add a token to the settings before the pool lists it. It checks that the token exists, reads its issuer's powers, and marks the reserve as a candidate. The report then carries a `token_not_in_pool` adjustment with the price used.

| Parameter | Value for a candidate |
|---|---|
| Price | supplied by the user, never by the oracle |
| Collateral factor | no default in the terminal; the page suggests 75% |
| Borrowing | off: a candidate is only tested as collateral |
| Interest curve | the one in our testnet pool; it does not affect the result, because nobody borrows the candidate |
| Deposit cap | none |

If the pool already holds a balance of the token, the clawback mark of that balance is used. Otherwise, the issuer's current flag decides.

### How much the backstop can take

The report is about one deposit size. `--suggest-cap` finds the largest total deposit whose worst case still fits in the pool's backstop:

1. The loss grows in proportion to the deposit, so one simulation gives an estimate.
2. The engine runs all scenarios again at that size, and lowers it if the loss does not fit.
3. If the pool's current cap is already below that size, it says so.

Money already queued to leave the backstop is not counted. The limit uses up the backstop, so a real cap needs a margin below it. It also assumes that no other token fails at the same time, and that the backstop's shares can be sold at today's price. It is a separate output: the report and its hash do not change.

## Results for the example

Testnet pool settings, $85,000 of collateral and about $54,500 of debt at liquidation:

| Scenario | Careful liquidator | Bad debt | Holder who only deposited the token |
|---|---|---|---|
| Business as usual | bids at ledger 200, pays it all | 0 | withdraws everything |
| Freeze | waits until ledger 400, pays nothing | $54,500 | withdraws nothing |
| Clawback | bids at ledger 361, pays $10,600 | $43,900 | withdraws nothing: the liquidator takes what is left |
| Unauthorized liquidator | waits until ledger 400, pays nothing | $54,500 | withdraws everything |

Bad debt moves to the backstop. The last scenario assumes that every liquidator is blocked.

## What happened on testnet

We use our own Blend installation, because activating a pool in the official one takes about 500,000 BLND. We controlled every account and the price oracle. All files are in [`testnet/deployments/`](../testnet/deployments).

### Full run, 2026-12-28

`npm run liquidation` ran the four scenarios to the end, each in a new pool. The borrower had 200,000 tokens of collateral and owed 11,000 USDC, and the price fell from $0.10 to $0.062.

| Scenario | Bid lands after | Paid | Collateral withdrawn | Bad debt | Share of the debt | Same share in the simulation |
|---|---|---|---|---|---|---|
| Business as usual | 198 ledgers | 11,000 | 198,000 of 198,000 | 0 | 0% | 0% |
| Freeze | 401 ledgers | 0 | 0, error 11 | 11,000 | 100% | 100% |
| Clawback | 362 ledgers | 2,090 | 35,000 of 200,000, error 10 on the rest | 8,910 | 81% | 80.5% |
| Unauthorized liquidator | 401 ledgers | 0 | 0, error 11 | 11,000 | 100% | 100% |

- Both errors come from the token contract, not the pool: 10 is `BalanceError` (not enough tokens) and 11 is `BalanceDeauthorizedError` (the issuer does not authorize one of the accounts). The number alone is ambiguous, because the pool has its own error 10.
- The bad debt is what the backstop owes in the pool's own books after the auction.
- Amounts differ from the example because the positions are smaller. The shares are comparable, because both runs give the borrower 85% of the tokens in the pool.
- The clawback bid landed one ledger after the point where the simulation bids, so it paid slightly less.
- In the first scenario, the bid lands just before ledger 200 to pay the whole debt, so the liquidator receives 99% of the collateral.

### Refused withdrawals, 2026-12-29

A call that fails in simulation is never sent, so the refusals above have no transaction. `npm run refused` simulates a depositor's withdrawal, lets the issuer act, and then sends it. Both failed on the network, with the errors in the token contract:

- [After a freeze](https://stellar.expert/explorer/testnet/tx/aa48350649e999088ab9a3ca8807cd40154ff42ce8d9df5619f4359c66e791da): `BalanceDeauthorizedError` (#11).
- [After a clawback](https://stellar.expert/explorer/testnet/tx/eafccbb1dc82e2ff46167d7eeba488705b1f8769672ffd0e5fd55bcb82ffb41a): `BalanceError` (#10). The pool had 25,000 tokens left and the withdrawal asked for 30,000.

This can also happen by chance: a withdrawal that passed simulation fails, and still pays a fee, if the issuer acts first.

When a transaction fails on the network, the scripts record its hash, and [`sororewind`](https://crates.io/crates/sororewind) can replay it.

### First drill, 2026-12-24

On pool `CBRJXE6R…`, the borrower took another loan after a freeze and again after a clawback of 200,000 tokens. A depositor could not withdraw from the frozen pool (error 11).

## What we saw on mainnet

This was a single reading, for context. The project itself is [testnet only](adr/0001-testnet-only.md).

On 2026-12-24 we read three Blend v2 pools, without sending any transaction. The list may be incomplete, and we did not read other protocols.

- All three hold tokens whose issuer can freeze balances.
- One accepts, as collateral, a token whose pool balance can be clawed back.
- That pool also holds tokens whose issuer has the clawback flag on, but whose pool balance does not carry the mark. They cannot be clawed back.

Exposure to clawback in Blend is therefore small today. Freeze Drill is meant for the decision **before a token is accepted as collateral**, not for tracking current losses.

**Disclosure rule:** we show a result to the pool's manager before publishing a report that names a real pool.

## The registry contract

`registry/` stores the SHA-256 of a report with its pool, token, engine version and settings hash. It is on testnet at [`CCJ5SS…PZ6N`](https://stellar.expert/explorer/testnet/contract/CCJ5SSGB3SCJVC2BU7ZCZ3OUJ2HCZAEKMXPBRNCS3OIZ4FLH3FWAPZ6N), with the example report [registered on 2026-12-28](https://stellar.expert/explorer/testnet/tx/f15937cd75e75900750d3c8cb371532636c440f225d0c77641549565901c556c).

- **It proves** that an author published exactly that file, and when. It does not say that the report is right.
- **No owner and no upgrades.** A record cannot be overwritten.
- **The author is part of the key.** Copying someone's hash first does not block the real author.
- **Records expire on Stellar unless renewed.** Publishing keeps a record alive for 120 days, and anyone can pay to extend it.

## Limits

- The copy is a new pool with two tokens. It does not include real users' positions or the pool's other tokens.
- Position sizes and the price drop are assumptions.
- The auction in which the backstop pays the bad debt is not simulated.
- Only classic Stellar tokens, with 7 decimals, are covered.
- For a token outside the pool, the price comes from the user.
- The test uses the powers the issuer has today. An issuer can turn them on later, unless its account is locked (`AUTH_IMMUTABLE`).
- **A testnet reset would erase the contracts and transactions linked here.** The drill can be repeated on the new network: `npm run stack` uploads any contract the network does not have. The recorded steps stay in `testnet/deployments/`.

## License

The project is AGPL-3.0, the same license as Blend v2, whose contracts it embeds.
