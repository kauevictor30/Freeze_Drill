import { writeFileSync } from "node:fs";
import { invoke, loadAccounts, readDeployment, units } from "./chain.ts";
import { REQUEST, SCENARIO } from "./pool.ts";
import { type Step, attempt, books, submit } from "./steps.ts";

const EXTRA_BORROW = units(1_000);
const SMALL_WITHDRAWAL = units(1_000);

const deployment = readDeployment();
const pool = deployment.pools.at(-1)?.id;
if (!pool) throw new Error("run `npm run pool` first");
const { RWA, USDC } = deployment.contracts;
const { issuer, lender, borrower } = await loadAccounts();
const steps: Step[] = [];

const authorize = (authorized: boolean) =>
  invoke(issuer, RWA!, "set_authorized", { id: pool, authorize: authorized });
const borrowMore = () =>
  submit(borrower, pool, [{ request_type: REQUEST.borrow, address: USDC!, amount: EXTRA_BORROW }]);
const tokens = async () => {
  const { expected, real } = await books(lender, pool, RWA!);
  return { expected: Number(expected) / 1e7, real: Number(real) / 1e7, gap: Number(expected - real) / 1e7 };
};

const before = await tokens();
await attempt(steps, "issuer freezes the pool", () => authorize(false));
await attempt(steps, "borrower takes another loan against frozen collateral", borrowMore);
await attempt(steps, "depositor withdraws the token from the frozen pool",
  () => submit(lender, pool, [{ request_type: REQUEST.withdrawCollateral, address: RWA!, amount: SMALL_WITHDRAWAL }]));
await attempt(steps, "issuer unfreezes the pool", () => authorize(true));
await attempt(steps, "issuer claws back the borrower's collateral",
  () => invoke(issuer, RWA!, "clawback", { from: pool, amount: units(SCENARIO.borrowerRwa) }));
const after = await tokens();
await attempt(steps, "borrower takes another loan without real collateral", borrowMore);

const report = { pool, poolWasm: deployment.wasm.pool, date: new Date().toISOString(), before, after, steps };
writeFileSync(new URL(`../deployments/drill-${pool.slice(0, 8)}.json`, import.meta.url),
  JSON.stringify(report, null, 2) + "\n");
console.log({ before, after });
