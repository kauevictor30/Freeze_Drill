import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Operation } from "@stellar/stellar-sdk";
import { classic, invoke, loadAccounts, read, readDeployment, server, units } from "./chain.ts";
import { REQUEST, SCENARIO, createPool, reserve } from "./pool.ts";
import { PRICES, assetsOf } from "./stack.ts";
import { type Request, type Step, attempt, books, collateralOf, debtOf, submit } from "./steps.ts";

const EVENTS = ["control", "freeze_pool", "clawback_pool", "unauthorized_liquidator"] as const;
type Event = (typeof EVENTS)[number];

interface Outcome {
  filledAfterLedgers: number;
  debt: string;
  paid: string;
  collateralClaim: string;
  collateralWithdrawn: string;
  badDebt: string;
}
interface Case {
  event: Event;
  pool: string;
  steps: Step[];
  debt?: string;
  books?: { expected: string; real: string };
  auctionLedger?: number;
  outcome?: Outcome;
}
interface Run {
  startedAt: string;
  poolWasm: string;
  contracts: Record<string, string>;
  liquidationPrice?: string;
  cases: Case[];
}

const SCALE = 10_000_000n;
const EXTRA_BORROW = units(1_000);
const FULL_BID = 200;
const ZERO_BID = 400;
const LEDGERS_TO_LAND = 3;
const FILE = new URL("../deployments/liquidation.json", import.meta.url);

const decimal = (v: bigint) => `${v / SCALE}.${String(v % SCALE).padStart(7, "0")}`;
const save = (run: Run) => writeFileSync(FILE, JSON.stringify(run, null, 2) + "\n");
const finished = (run: Run) => run.cases.length === EVENTS.length && run.cases.every((c) => c.outcome);

const deployment = readDeployment();
const { RWA, USDC, oracle, backstop } = deployment.contracts;
if (!RWA || !USDC || !oracle || !backstop) throw new Error("run `npm run stack` first");
const accounts = await loadAccounts();
const { admin, issuer, lender, borrower, liquidator, blockedLiquidator } = accounts;
const bidderOf = (event: Event) => (event === "unauthorized_liquidator" ? blockedLiquidator : liquidator);

function trigger(event: Event, pool: string) {
  const authorize = (id: string) => invoke(issuer, RWA!, "set_authorized", { id, authorize: false });
  switch (event) {
    case "control": return null;
    case "freeze_pool": return { step: "issuer freezes the pool", action: () => authorize(pool) };
    case "clawback_pool": return {
      step: "issuer claws back the collateral",
      action: () => invoke(issuer, RWA!, "clawback", { from: pool, amount: units(SCENARIO.borrowerRwa) }),
    };
    case "unauthorized_liquidator": return {
      step: "issuer revokes the liquidator's authorization",
      action: () => authorize(blockedLiquidator.publicKey()),
    };
  }
}

function liquidationPrice(debt: bigint): bigint {
  const factor = (BigInt(reserve(0.75, 0.75).c_factor) * BigInt(reserve(0.95, 0.95).l_factor)) / SCALE;
  const coverage = SCALE + ((SCALE - factor) * 45n) / 100n;
  return (((debt * units(PRICES.usdc)) / units(SCENARIO.borrowerRwa)) * coverage) / SCALE;
}

async function setPrice(rwa: bigint) {
  return invoke(accounts.oracle, oracle!, "set_price_stable", { prices: [units(PRICES.usdc), rwa] });
}

async function required(steps: Step[], step: string, action: Parameters<typeof attempt>[2]) {
  if (!(await attempt(steps, step, action))) throw new Error(`cannot continue: ${step}`);
}

async function openPools(run: Run): Promise<void> {
  const { RWA: asset } = assetsOf(accounts);
  await classic(admin, [Operation.changeTrust({ asset, source: blockedLiquidator.publicKey() })], [blockedLiquidator]);
  for (const event of EVENTS.slice(run.cases.length)) {
    const { id: pool, txs } = await createPool();
    run.cases.push({ event, pool, steps: [{ step: "borrower opens the loan", ok: true, tx: txs.borrow }] });
    save(run);
  }
}

async function causeTrouble(run: Run): Promise<void> {
  for (const c of run.cases.filter((c) => !c.debt)) {
    console.log(`\n${c.event} ${c.pool}`);
    const change = trigger(c.event, c.pool);
    if (change) await required(c.steps, change.step, change.action);
    await attempt(c.steps, "borrower takes another loan",
      () => submit(borrower, c.pool, [{ request_type: REQUEST.borrow, address: USDC!, amount: EXTRA_BORROW }]));
    c.debt = decimal(await debtOf(lender, c.pool, borrower.publicKey(), USDC!));
    const { expected, real } = await books(lender, c.pool, RWA!);
    c.books = { expected: decimal(expected), real: decimal(real) };
    save(run);
  }
}

async function openAuctions(run: Run): Promise<void> {
  if (run.cases.every((c) => c.auctionLedger)) return;
  const price = liquidationPrice(units(Math.max(...run.cases.map((c) => Number(c.debt)))));
  run.liquidationPrice = decimal(price);
  await setPrice(price);
  for (const c of run.cases.filter((c) => !c.auctionLedger)) {
    await required(c.steps, `${c.event}: liquidation auction starts`, async () => {
      const sent = await invoke<{ block: number }>(lender, c.pool, "new_auction", {
        auction_type: 0, user: borrower.publicKey(), bid: [USDC], lot: [RWA], percent: 100,
      });
      c.auctionLedger = Number(sent.result.block);
      return sent;
    });
    save(run);
  }
}

async function rationalBid({ event, pool }: Case, price: bigint): Promise<number> {
  if (event === "control") return FULL_BID - LEDGERS_TO_LAND;
  if (event !== "clawback_pool") return ZERO_BID;
  const [debt, claim, held] = await Promise.all([
    debtOf(lender, pool, borrower.publicKey(), USDC!),
    collateralOf(lender, pool, borrower.publicKey(), RWA!),
    read<bigint>(lender, RWA!, "balance", { id: pool }),
  ]);
  const value = ((claim < held ? claim : held) * price) / SCALE;
  for (let ledgers = FULL_BID; ledgers < ZERO_BID; ledgers++) {
    if ((debt * BigInt(ZERO_BID - ledgers)) / BigInt(ZERO_BID - FULL_BID) <= value) return ledgers;
  }
  return ZERO_BID;
}

async function waitFor(ledger: number): Promise<void> {
  for (;;) {
    const { sequence } = await server.getLatestLedger();
    if (sequence >= ledger) return;
    console.log(`ledger ${sequence}, waiting for ${ledger}`);
    await new Promise((done) => setTimeout(done, Math.min((ledger - sequence) * 2_500, 60_000)));
  }
}

async function settle(c: Case): Promise<void> {
  const { event, pool, steps } = c;
  const bidder = bidderOf(event);
  const me = bidder.publicKey();
  const debt = await debtOf(lender, pool, borrower.publicKey(), USDC!);
  const paysNothing = event === "freeze_pool" || event === "unauthorized_liquidator";
  const fill: Request[] = [{ request_type: REQUEST.fillLiquidation, address: borrower.publicKey(), amount: 100n }];
  if (!paysNothing) fill.push({ request_type: REQUEST.repay, address: USDC!, amount: (debt * 101n) / 100n });

  const cash = () => (paysNothing ? Promise.resolve(0n) : read<bigint>(lender, USDC!, "balance", { id: me }));
  const tokens = () => read<bigint>(lender, RWA!, "balance", { id: me });
  const [cashBefore, tokensBefore] = await Promise.all([cash(), tokens()]);
  await required(steps, `${event}: liquidator fills the auction`, () => submit(bidder, pool, fill));
  const paid = cashBefore - (await cash());

  const claim = await collateralOf(lender, pool, me, RWA!);
  const withdraw = (amount: bigint) =>
    submit(bidder, pool, [{ request_type: REQUEST.withdrawCollateral, address: RWA!, amount }]);
  const whole = await attempt(steps, `${event}: liquidator withdraws all the collateral`, () => withdraw(claim + 1n));
  const held = await read<bigint>(lender, RWA!, "balance", { id: pool });
  if (!whole && held < claim) {
    await attempt(steps, `${event}: liquidator withdraws what the pool still holds`, () => withdraw(held));
  }

  c.outcome = {
    filledAfterLedgers: steps.find((s) => s.step.endsWith("fills the auction"))!.ledger! - c.auctionLedger!,
    debt: decimal(debt), paid: decimal(paid), collateralClaim: decimal(claim),
    collateralWithdrawn: decimal((await tokens()) - tokensBefore),
    badDebt: decimal(await debtOf(lender, pool, backstop!, USDC!)),
  };
}

const saved = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Run) : null;
const run: Run = saved && !finished(saved) ? saved : {
  startedAt: new Date().toISOString(), poolWasm: deployment.wasm.pool!,
  contracts: { RWA, USDC, oracle, backstop }, cases: [],
};
await openPools(run);
await causeTrouble(run);
await openAuctions(run);
const price = units(Number(run.liquidationPrice));

const queue = await Promise.all(run.cases.filter((c) => !c.outcome)
  .map(async (c) => ({ c, ledger: c.auctionLedger! + (await rationalBid(c, price)) })));
for (const { c, ledger } of queue.sort((a, b) => a.ledger - b.ledger)) {
  await waitFor(ledger);
  await settle(c);
  save(run);
}
console.table(Object.fromEntries(run.cases.map((c) => [c.event, c.outcome])));
