// Põe na rede dois saques recusados. Um saque que já falha na simulação nunca é enviado, então
// aqui ele é simulado antes, o emissor age, e só depois a transação é enviada.
import { writeFileSync } from "node:fs";
import { invoke, loadAccounts, read, readDeployment, send, units } from "./chain.ts";
import { REQUEST, SCENARIO, createPool } from "./pool.ts";
import { type Step, attempt, prepareSubmit } from "./steps.ts";

const KEPT_AFTER_CLAWBACK = 25_000;
const SMALL_WITHDRAWAL = 1_000;
const LARGE_WITHDRAWAL = 30_000;

const { RWA } = readDeployment().contracts;
if (!RWA) throw new Error("run `npm run stack` first");
const { issuer, lender } = await loadAccounts();
const { id: pool } = await createPool();
const steps: Step[] = [];

const authorize = (value: boolean) => invoke(issuer, RWA, "set_authorized", { id: pool, authorize: value });
const prepareWithdrawal = (tokens: number) => prepareSubmit(
  lender, pool, [{ request_type: REQUEST.withdrawCollateral, address: RWA, amount: units(tokens) }],
);

const small = await prepareWithdrawal(SMALL_WITHDRAWAL);
await attempt(steps, "issuer freezes the pool", () => authorize(false));
await attempt(steps, "depositor's withdrawal, simulated before the freeze", () => send(small));
await attempt(steps, "issuer unfreezes the pool", () => authorize(true));

const large = await prepareWithdrawal(LARGE_WITHDRAWAL);
const taken = SCENARIO.lenderRwa + SCENARIO.borrowerRwa - KEPT_AFTER_CLAWBACK;
await attempt(steps, "issuer claws back most of the pool's balance",
  () => invoke(issuer, RWA, "clawback", { from: pool, amount: units(taken) }));
await attempt(steps, "depositor's withdrawal, simulated before the clawback", () => send(large));

const left = Number(await read<bigint>(lender, RWA, "balance", { id: pool })) / 1e7;
const report = {
  pool, token: RWA, date: new Date().toISOString(),
  withdrawals: { small: SMALL_WITHDRAWAL, large: LARGE_WITHDRAWAL }, poolBalanceAfterClawback: left, steps,
};
writeFileSync(new URL("../deployments/refused-withdrawals.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
console.log({ pool, poolBalanceAfterClawback: left });
