## The problem

Many tokenized funds and bonds let their issuer freeze or claw back balances. When that happens to collateral held by a lending pool, the collateral is locked or gone. The pool does not notice, and keeps lending.

We reproduced this on testnet, with the same pool contract that Blend v2 runs on mainnet:

- [The issuer claws back the collateral](https://stellar.expert/explorer/testnet/tx/2047fd65304ee512f5ae74b70aa02dc9b7417ae2dbf223545c812d3141a39af4). The pool's books still show 235,000 tokens. It holds 35,000.
- [The borrower takes out another loan anyway](https://stellar.expert/explorer/testnet/tx/006c04c5a717da23d268f00485bf18ed17aa589a58b3783d2d6b23a11e82da34).

## What Freeze Drill does

It reads a Blend v2 pool, rebuilds it on your computer with Blend's real contracts, and runs four scenarios. In the built-in example, with $85,000 of collateral and $54,500 of debt:

| Scenario | Debt nobody pays |
|---|---|
| Business as usual | none |
| The issuer freezes the collateral | $54,500 |
| The issuer claws back the collateral | $43,900 |
| The collateral buyer is not authorized to hold the token | $54,500 |

It is for people who manage a lending pool and need to know the risk of a token **before accepting it** as collateral. It does not guard a pool after the issuer acts. It gives the numbers while the answer can still be no, or a lower cap.

It also shows how much of the token is too much. In the example, above $114,667 deposited, the worst case no longer fits in the pool's backstop, its insurance fund.

## On a pool we did not create

[TestnetV2](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) is a public Blend v2 pool on testnet. None of its tokens can be frozen or clawed back. We simulated what would change if it accepted one that can, with $85,000 deposited:

- A freeze would leave $54,500 of debt unpaid, and a clawback $43,900.
- Above $303,859 deposited, the worst case would no longer fit in the backstop.

The README has the addresses to paste, so you can repeat it. Nothing was sent to the pool.

## How it uses Stellar

- **Issuer powers:** it reads the issuer's flags and the clawback mark on the pool's own balance. A balance created before the issuer turned clawback on cannot be clawed back, so checking the flag alone can give the wrong answer.
- **Soroban simulation:** it runs Blend's pool contract with real Stellar Asset Contracts.
- **On-chain registry:** the same input always gives the same report, byte for byte. Our Soroban contract stores the report's hash, so anyone can check that it has not changed.

## Check it yourself

- Live demo, nothing to install: https://freeze-drill.vercel.app/
- Video: https://cdn.jsdelivr.net/gh/kauevictor30/Freeze_Drill@main/docs/demo.mp4
- Code and instructions: https://github.com/Dione-b/freeze-drill
- Run it on your computer with Docker, then open http://localhost:4173: `docker run --rm -p 4173:4173 ghcr.io/dione-b/freeze-drill`
- There is no hosted demo.
- Registry contract, written for this project (testnet): [`CCJ5SSGB3SCJVC2BU7ZCZ3OUJ2HCZAEKMXPBRNCS3OIZ4FLH3FWAPZ6N`](https://stellar.expert/explorer/testnet/contract/CCJ5SSGB3SCJVC2BU7ZCZ3OUJ2HCZAEKMXPBRNCS3OIZ4FLH3FWAPZ6N)
- [Transaction that registered the example report](https://stellar.expert/explorer/testnet/tx/f15937cd75e75900750d3c8cb371532636c440f225d0c77641549565901c556c)

## What is real and what is simulated

- **On testnet:** all four scenarios, from the event to the liquidation. The debt left unpaid was 0%, 100%, 81% and 100%. The simulation gave 0%, 100%, 80.5% and 100%. The key transactions are linked in the README.
- **Failed on testnet:** a depositor's withdrawals, [after a freeze](https://stellar.expert/explorer/testnet/tx/aa48350649e999088ab9a3ca8807cd40154ff42ce8d9df5619f4359c66e791da) and [after a clawback](https://stellar.expert/explorer/testnet/tx/eafccbb1dc82e2ff46167d7eeba488705b1f8769672ffd0e5fd55bcb82ffb41a). They were simulated before the issuer acted and sent after.
- **Testnet only:** nothing here ran on mainnet, and we have no report from a mainnet pool.
- **Simulated:** all the dollar amounts above, including the ones for TestnetV2.
- **Assumptions:** position sizes and the price drop. We controlled the test accounts and the price oracle.
- **Not validated yet:** demand from pool managers.

The code is not audited.

## What comes next

1. Put reports in front of pool managers and learn what would change their decision.
2. Watch tokens a pool already accepts, and warn when an issuer turns one of these powers on.
