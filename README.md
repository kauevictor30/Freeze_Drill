# Freeze Drill

[![CI](https://github.com/Dione-b/freeze-drill/actions/workflows/ci.yml/badge.svg)](https://github.com/Dione-b/freeze-drill/actions/workflows/ci.yml)

**A stress test for lending pools on Stellar.** It answers one question: what happens to the pool's money if the issuer freezes or claws back the token used as collateral?

[**Watch the demo** (1:47, captions, no sound)](https://cdn.jsdelivr.net/gh/kauevictor30/Freeze_Drill@main/docs/demo.mp4) · [Leia em português](README.pt-BR.md) · [How it works in detail](docs/technical.md)

> Prototype for Stellar Hacks: Full Orbit. Not audited. All transactions are on testnet, with worthless tokens.

## The problem

Many tokenized funds and bonds let their issuer **freeze** or **claw back** balances. If that happens to a token a lending pool holds as collateral, the collateral is locked or gone. **The pool does not notice, and keeps lending.**

We reproduced this on testnet, with the same pool contract that Blend v2 runs on mainnet:

1. [The issuer claws back the collateral](https://stellar.expert/explorer/testnet/tx/2047fd65304ee512f5ae74b70aa02dc9b7417ae2dbf223545c812d3141a39af4). The pool's books still show 235,000 tokens; it holds 35,000.
2. [The borrower takes out more money anyway](https://stellar.expert/explorer/testnet/tx/006c04c5a717da23d268f00485bf18ed17aa589a58b3783d2d6b23a11e82da34).

## What it does

Freeze Drill reads a pool's settings, rebuilds the pool on your machine with Blend's real contracts, and runs four scenarios. In the built-in example, with $85,000 of collateral and $54,500 of debt:

| Scenario | Debt nobody pays |
|---|---|
| Business as usual | none |
| The issuer freezes the collateral | $54,500 |
| The issuer claws back the collateral | $43,900 |
| The collateral buyer is not authorized to hold the token | $54,500 |

The loss falls first on the pool's *backstop*, its insurance fund. We also ran the four scenarios [live on testnet](#the-four-scenarios-live), and the results match.

It also answers how much of the token is too much: in the example, above **$114,667** deposited, the worst case no longer fits in the backstop. The engine runs the test again at that limit to confirm it.

**Who it is for:** people who manage a pool and need to know the risk of a token **before accepting it** as collateral. Freeze Drill does not guard a pool after the issuer acts. It gives the numbers while the answer can still be no, or a lower cap.

![Report for the example: business as usual holds, the other three scenarios fail](docs/report.png)

### On a pool we did not create

[TestnetV2](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) is a public Blend v2 pool on testnet. None of its tokens can be frozen or clawed back. We asked what would change if it accepted one that can, with $85,000 deposited at a 75% collateral factor:

- **Before:** no token in the pool has this risk.
- **After:** a freeze leaves $54,500 of debt unpaid, and a clawback leaves $43,900.
- **Limit:** above **$303,859** deposited, the worst case no longer fits in the backstop.

This is a simulation with our own test token, on settings read on 2026-12-29. Nothing was sent to the pool. [Try it yourself](#test-a-token-before-listing-it).

## Run it

**[Open the live demo](https://freeze-drill.vercel.app/)** and click **Use an example**. Nothing to install. You can also paste a pool address, or open **Test a token before listing it** to try a token the pool does not list. The page is in English and Portuguese.

### On your own computer

With Docker, on Intel or Apple Silicon, no build and no clone needed. Run this and open http://localhost:4173:

```bash
docker run --rm -p 4173:4173 ghcr.io/dione-b/freeze-drill
```

Or from the source, with [Rust](https://rustup.rs) and [Node.js](https://nodejs.org) 22.18 or newer:

```bash
cd web
npm start
```

From the source, the first run takes a few minutes, because it compiles the engine. To build the image yourself, run `docker build -t freeze-drill .`. CI [publishes the image](.github/workflows/image.yml) only if it reproduces the report registered on testnet.

## Check it on testnet

| Contract | Address |
|---|---|
| **Report registry, written for this project** | [`CCJ5SS…PZ6N`](https://stellar.expert/explorer/testnet/contract/CCJ5SSGB3SCJVC2BU7ZCZ3OUJ2HCZAEKMXPBRNCS3OIZ4FLH3FWAPZ6N) |
| Lending pool (Blend v2) | [`CBRJXE…ZZKY`](https://stellar.expert/explorer/testnet/contract/CBRJXE6R3OTODQRTYVRTB47YVBTDLTKJDFAIYCU4XB7JYLYHJ7NZZZKY) |
| Test RWA token, which its issuer can freeze and claw back | [`CDUXVM…CCBV`](https://stellar.expert/explorer/testnet/contract/CDUXVMBYRVYXMCIVUV6JFEMODKYX4AZW4IZDXL5INRMM4NVB76G3CCBV) |
| Test USDC | [`CBTZKQ…HIBQ`](https://stellar.expert/explorer/testnet/contract/CBTZKQGLTMJRRRNEMOEHVTCHADQCPEBP2UWWQLXQ3BBS7VCQLZUSHIBQ) |
| Price oracle | [`CBBLRT…5WYT`](https://stellar.expert/explorer/testnet/contract/CBBLRTLTZVNLHVWEVMUAZIK3KIWGJFH2KL6RUEH7CNBV3AHI4LUR5WYT) |
| Backstop | [`CB34YE…V2B3`](https://stellar.expert/explorer/testnet/contract/CB34YEI6IKCJTCHVWLV7QKAYSWKV7CLJRBDASY26IKIQMWCBNO5KV2B3) |
| Pool factory | [`CAVUHI…KFDS`](https://stellar.expert/explorer/testnet/contract/CAVUHI4QA7WWG6BRVEKR3XVYTVG3Q6PXJSYR6EGDOFNVGT46QF75KFDS) |

The report for the built-in example is registered there: [contract deployed](https://stellar.expert/explorer/testnet/tx/6019edf6841988f3d54e64b428a4145d3f7c96ad6dc01ff230ca6a2e789cec19), [report registered](https://stellar.expert/explorer/testnet/tx/f15937cd75e75900750d3c8cb371532636c440f225d0c77641549565901c556c). Run the example on the page, and it finds the record by the report's SHA-256, `82bb26d8…2701`. The contract's wasm hash, `e804730c…a160`, is the one CI prints when it builds `registry/`.

### The four scenarios, live

We ran the same four scenarios on testnet, each in its own pool, with 200,000 test tokens as collateral and a debt of 11,000 test USDC:

| Pool | Event | Another loan | Liquidator pays | Liquidator withdraws | Debt nobody pays |
|---|---|---|---|---|---|
| [Business as usual](https://stellar.expert/explorer/testnet/contract/CAMJIFXL63RK6HXIALS3U65UDWLXV5IDNEY6KA7NMPQUUS77OOVOVUPA) | none | [accepted](https://stellar.expert/explorer/testnet/tx/655562eb37e48581a1d69cdff0f59892ad7bcbd0d3df279fe4c3c8cdf2040f5b) | [11,000](https://stellar.expert/explorer/testnet/tx/9dd01722e86b154c045fb8a5de8958bb21830e5abe92f844c9885f8cf28a5b92) | [everything](https://stellar.expert/explorer/testnet/tx/88d8ed3621514aa51adbdc6fcb9ac14817076eb5e23e4246d79fbcb0d0b9c983) | 0 |
| [Freeze](https://stellar.expert/explorer/testnet/contract/CBAZYIWHXCCPJBV4K2CRMSBBXIOLARGGMMF6B52BWYRHYG3NJXIEEMJL) | [done](https://stellar.expert/explorer/testnet/tx/712165a3e5c205f50e34b997dd70870785fd55e050a1343297aa4e5500ea8301) | [accepted](https://stellar.expert/explorer/testnet/tx/6f805b6d5c1f090dec7178eaa872bbcc240bda57524061a50c9326039e2e1b35) | [0](https://stellar.expert/explorer/testnet/tx/08381382deeb52ff7475a05c726f89e252036985cd864dcf11c5089c93ee2a6b) | nothing, error 11 | **11,000** (100%) |
| [Clawback](https://stellar.expert/explorer/testnet/contract/CD7O6QJNNU4QBQLGUG4GWN3LRGSLQK654BXC6J45RACBERWGA7Q65LGM) | [done](https://stellar.expert/explorer/testnet/tx/c25b55e87fabdfb20a4a38eebc242e27cee590e226d4bc96f2bcac176521cee4) | [accepted](https://stellar.expert/explorer/testnet/tx/a135fece5080db66e3f7bc3383763afa37b942ad83a27a0fe99ab5101efeb3a0) | [2,090](https://stellar.expert/explorer/testnet/tx/570760e51d08b52c97256cc47a40c8b7e9451fc1d6595d2e9f30e3f5335db57f) | [35,000 of 200,000 tokens](https://stellar.expert/explorer/testnet/tx/664e7171cb9129638aa4b4d2c501b4180d726c40a95b7c8fdbd999e7877a9236) | **8,910** (81%) |
| [Unauthorized liquidator](https://stellar.expert/explorer/testnet/contract/CBP6RQF2NWL5KBFF7D6RE3JR7GRS47FCWFDCHPJVZTLN3RMRMUILGP4Z) | [done](https://stellar.expert/explorer/testnet/tx/19d1c043a7939bbae995b8eb8a29719b581a1dba27512a6b974367e0826472f9) | [accepted](https://stellar.expert/explorer/testnet/tx/f6dc76ee4fe6a767cb309022c17368adbdb4f27c83c51033802f8bab62a35a91) | [0](https://stellar.expert/explorer/testnet/tx/0182ad103225f315f0d482d1fdb05ad58fe3fa9bb65b1fecd381d433cdceadff) | nothing, error 11 | **11,000** (100%) |

**The simulation predicted this.** It leaves 80.5% of the debt unpaid after a clawback, against 81% on testnet, and the same 0% and 100% in the other scenarios. The small gap comes from the bid landing one ledger later.

### Withdrawals that failed on the network

"Error 11" in the table comes from the simulation that runs before sending, so those withdrawals never reached the network. To get a refusal anyone can check, we simulated a **depositor's** withdrawal, let the issuer act, and only then sent it. This was in [another pool](https://stellar.expert/explorer/testnet/contract/CDZPYJGCGUAOTDJX6RCCNZHYCWLMXOK67KIP4OLFBDT6YK2TEVCTVRYR):

| The issuer | Withdrawal sent after that | Error in the token contract |
|---|---|---|
| [freezes the pool](https://stellar.expert/explorer/testnet/tx/95449f079bd52bbfcbd9a4af745168623cd4ef990fa66e4fd31578f1e322a79c) | [failed](https://stellar.expert/explorer/testnet/tx/aa48350649e999088ab9a3ca8807cd40154ff42ce8d9df5619f4359c66e791da): 1,000 tokens | `BalanceDeauthorizedError` (#11) |
| [claws back all but 25,000 tokens](https://stellar.expert/explorer/testnet/tx/d1864245260fe77f41adc41e9503a23de7727ead85f6869ffb10e02e2d67cc0b) | [failed](https://stellar.expert/explorer/testnet/tx/eafccbb1dc82e2ff46167d7eeba488705b1f8769672ffd0e5fd55bcb82ffb41a): 30,000 tokens | `BalanceError` (#10) |

To see why each one failed, run `sororewind <transaction hash>`. [sororewind](https://crates.io/crates/sororewind) is a separate tool by the same author. It only works while the network still serves the transaction, about a week.

In the freeze and clawback pools, the other loan is the flaw: the pool lends against collateral that is locked or gone. We controlled every account and the test price oracle. All steps are in [`liquidation.json`](testnet/deployments/liquidation.json) and [`refused-withdrawals.json`](testnet/deployments/refused-withdrawals.json), and an [earlier drill](testnet/deployments/drill-CBRJXE6R.json) ran on the example pool above.

## How it fits together

```mermaid
flowchart LR
  pool[(Pool on Stellar)] -->|settings, issuer powers| reader["reader/"]
  reader --> engine["engine/<br>Blend contracts, 4 scenarios"]
  engine --> report[JSON report]
  report --> web["web/"]
  report -->|SHA-256| registry["registry/<br>Soroban contract"]
  web -.->|is this hash registered?| registry
```

| Folder | Content |
|---|---|
| `reader/` | reads a pool's settings and each issuer's powers |
| `engine/` | runs the simulation and writes the report |
| `web/` | the page |
| `registry/` | Soroban contract that stores the hash of each report, to prove it has not changed |
| `testnet/` | repeats the drill on testnet and registers reports |
| `spike/` | first experiments |

The same input always gives the same report, byte for byte. That is why its hash works as proof.

## From the terminal

```bash
cd engine
cargo run -- configs/testnet-rwa.json --asset RWATEST
```

In each scenario of the report, `failures` lists what went wrong:

| In the report | Meaning |
|---|---|
| `books_overstate_collateral` | the pool records more collateral than it holds |
| `borrow_accepted_after_event` | the pool kept lending after the event |
| `liquidator_cannot_exit` | the collateral buyer could not withdraw all of it |
| `bad_debt` | some debt was left that nobody paid |

To test another testnet pool, read it first. This only reads public data: no transactions, no keys.

```bash
cd reader
npm install
npm run --silent read -- POOL_ADDRESS > ../pool.json
cd ../engine
cargo run -- ../pool.json --asset TOKEN_CODE
```

- `--c-factor 0.75` tests a token the pool does not accept as collateral yet, counting each $100 as $75.
- `--network mainnet`, in the read step, reads a mainnet pool. This is experimental: the project is [built and tested on testnet only](docs/adr/0001-testnet-only.md).
- `--suggest-cap` prints the deposit limit instead of the report.
- `MAINNET_RPC_URL` and `TESTNET_RPC_URL` set your own RPC server. If it does not answer, the reader tries the public ones.

### Test a token before listing it

On the page, paste these values:

| Field | Value |
|---|---|
| Pool address | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` |
| Token, under **Test a token before listing it** | `BONDTEST:GAXALJJ72HSTOBZETML6AKI2HO52PAQ3EDXGILROWZ4PF2S7QCBIOUWY` |
| Price | `2.50` |

From the terminal, give the token and a price when you read the pool:

```bash
cd reader
npm run --silent read -- CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF \
  --candidate BONDTEST:GAXALJJ72HSTOBZETML6AKI2HO52PAQ3EDXGILROWZ4PF2S7QCBIOUWY --price 2.50 > ../pool.json
cd ../engine
cargo run -- ../pool.json --asset BONDTEST --c-factor 0.75
```

The report says that the token is not in the pool and shows the price you gave. You must choose the collateral factor, because that is the decision being tested.

The pool changes over time, and so do the numbers. To get the ones above, use the saved reading, `configs/testnet-v2-bondtest.json`, in place of `../pool.json`.

## Repeat the drill

```bash
cd testnet
npm install
rm deployments/testnet.json   # removes our addresses, so you create your own
npm run stack                 # installs the contracts, and uploads the ones the network lacks
npm run pool                  # creates a pool with a loan
npm run drill                 # freezes and claws back the collateral
npm run refused               # sends two withdrawals that fail, in a new pool
npm run liquidation           # runs the four scenarios to the end, about 45 minutes
```

Test accounts are created automatically. A clawback cannot be undone, so each pool works for one drill. To repeat, run `npm run pool` and `npm run drill`. The liquidation creates its own pools, and resumes where it stopped if interrupted.

## Limits

- Everything here ran on testnet. Reading a mainnet pool is possible, but not covered by our tests.
- It tests a fresh copy of the pool, not its users' real positions.
- The amounts and the price drop are assumptions, not forecasts.
- It only covers Blend v2 pools and classic Stellar tokens.
- For a token outside the pool, you supply the price.
- It checks the powers the issuer has today. An issuer can turn them on later, unless its account is locked (`AUTH_IMMUTABLE`).
- The registry proves that a report has not changed, not that it is right.

## Tests

```bash
(cd engine && cargo test && cargo build --release)
(cd registry && cargo test)
(cd reader && npm install && npm test)
(cd web && npm install && npm test)   # needs the two steps above: engine build and reader
```

To try the registry without publishing anything, use a local Stellar network. You need Docker and [`stellar-cli`](https://developers.stellar.org/docs/tools/cli) 30 or newer.

```bash
docker run --rm -d -p 127.0.0.1:8000:8000 stellar/quickstart:testing --local --enable rpc,horizon --limits unlimited
(cd registry && stellar contract build)
(cd engine && cargo run -- configs/testnet-rwa.json --asset RWATEST > ../relatorio.json)
cd testnet && STELLAR_NETWORK=local npm run register -- ../relatorio.json
```

After restarting the local network, delete `testnet/deployments/local.json`: the old contracts no longer exist.

## License

AGPL-3.0, the same as Blend v2.
