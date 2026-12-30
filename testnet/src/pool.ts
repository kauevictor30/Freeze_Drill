// Cria um pool ativo com um RWA que o emissor pode congelar e confiscar, e abre um empréstimo.
import { randomBytes } from "node:crypto";
import { Operation } from "@stellar/stellar-sdk";
import {
  type PoolRecord, classic, invoke, loadAccounts, read, readDeployment, units, writeDeployment,
} from "./chain.ts";
import { PRICES, assetsOf } from "./stack.ts";

export const REQUEST = {
  supplyCollateral: 2, withdrawCollateral: 3, borrow: 4, repay: 5, fillLiquidation: 6,
} as const;

/** Posições do cenário, em unidades do token. As mesmas do teste local em spike/. */
export const SCENARIO = {
  lenderUsdc: 30_000, lenderRwa: 35_000, borrowerRwa: 200_000, borrowUsdc: 10_000,
  backstopLp: 50_001, backstopBlnd: 500_100, backstopUsdc: 12_510,
};

export const reserve = (cFactor: number, lFactor: number) => ({
  index: 0, decimals: 7, c_factor: Number(units(cFactor)), l_factor: Number(units(lFactor)),
  util: 8_000_000, max_util: 9_500_000, r_base: 50_000, r_one: 500_000, r_two: 1_000_000,
  r_three: 10_000_000, reactivity: 20, supply_cap: 2n ** 127n - 1n, enabled: true,
});

export async function createPool(): Promise<PoolRecord> {
  const d = readDeployment();
  const c = d.contracts;
  if (!c.backstop) throw new Error("rode `npm run stack` antes");
  const a = await loadAccounts();
  const { admin, issuer, lender, borrower, liquidator } = a;
  const { BLND, USDC, RWA } = assetsOf(a);
  const s = SCENARIO;
  const txs: Record<string, string> = {};

  const pay = (to: typeof admin, asset: typeof USDC, from: typeof admin, amount: number) =>
    Operation.payment({
      destination: to.publicKey(), asset, source: from.publicKey(), amount: String(amount),
    });

  const [pool] = await Promise.all([
    (async () => {
      txs.fund = await classic(admin, [
        pay(lender, BLND, admin, s.backstopBlnd),
        pay(lender, USDC, admin, s.backstopUsdc + s.lenderUsdc),
        pay(lender, RWA, issuer, s.lenderRwa),
        pay(borrower, RWA, issuer, s.borrowerRwa),
        pay(liquidator, USDC, admin, 50_000),
      ], [issuer]);
      const created = await invoke<string>(admin, c.poolFactory, "deploy", {
        admin: admin.publicKey(), name: "Simulado", salt: randomBytes(32), oracle: c.oracle,
        backstop_take_rate: 1_000_000, max_positions: 6, min_collateral: 0n,
      });
      txs.deployPool = created.hash;
      return created.result;
    })(),
    invoke(a.oracle, c.oracle, "set_price_stable", {
      prices: [units(PRICES.usdc), units(PRICES.rwa)],
    }),
  ]);
  console.log("pool publicado:", pool);

  await Promise.all([
    (async () => {
      const reserves = [[c.USDC, reserve(0.95, 0.95)], [c.RWA, reserve(0.75, 0.75)]] as const;
      for (const [asset, metadata] of reserves) {
        await invoke(admin, pool, "queue_set_reserve", { asset, metadata });
        await invoke(admin, pool, "set_reserve", { asset });
      }
    })(),
    (async () => {
      await invoke(lender, c.comet, "join_pool", {
        pool_amount_out: units(s.backstopLp),
        max_amounts_in: [units(s.backstopBlnd), units(s.backstopUsdc)], user: lender.publicKey(),
      });
      txs.fundBackstop = (await invoke(lender, c.backstop, "deposit", {
        from: lender.publicKey(), pool_address: pool, amount: units(s.backstopLp),
      })).hash;
    })(),
  ]);
  txs.activate = (await invoke(admin, pool, "set_status", { pool_status: 0 })).hash;
  console.log("pool ativo");

  const submit = async (who: typeof admin, requests: object[]) => (await invoke(who, pool, "submit", {
    from: who.publicKey(), spender: who.publicKey(), to: who.publicKey(), requests,
  })).hash;
  const req = (request_type: number, address: string, amount: number) =>
    ({ request_type, address, amount: units(amount) });

  txs.lenderSupply = await submit(lender, [
    req(REQUEST.supplyCollateral, c.USDC, s.lenderUsdc),
    req(REQUEST.supplyCollateral, c.RWA, s.lenderRwa),
  ]);
  txs.borrow = await submit(borrower, [
    req(REQUEST.supplyCollateral, c.RWA, s.borrowerRwa),
    req(REQUEST.borrow, c.USDC, s.borrowUsdc),
  ]);

  const record = { id: pool, createdAt: new Date().toISOString(), txs };
  d.pools.push(record);
  writeDeployment(d);

  const [config, balance] = await Promise.all([
    read<{ status: number }>(admin, pool, "get_config"),
    read<bigint>(admin, c.RWA, "balance", { id: pool }),
  ]);
  console.log({ status: config.status, rwaNoPool: Number(balance) / 1e7, emprestimo: txs.borrow });
  return record;
}

if (import.meta.main) await createPool();
