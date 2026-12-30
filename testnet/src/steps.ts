import type { Keypair } from "@stellar/stellar-sdk";
import { TransactionFailed, invoke, prepare, read } from "./chain.ts";

export interface Step { step: string; ok: boolean; tx?: string; ledger?: number; error?: string }
export interface Reserve {
  config: { index: number };
  data: { b_rate: bigint; b_supply: bigint; d_rate: bigint; d_supply: bigint };
}
export interface Request { request_type: number; address: string; amount: bigint }
interface Positions { collateral: [number, bigint][]; liabilities: [number, bigint][] }

export const RATE_SCALE = 10n ** 12n;

const submitArgs = (who: Keypair, requests: Request[]) =>
  ({ from: who.publicKey(), spender: who.publicKey(), to: who.publicKey(), requests });
export const submit = (who: Keypair, pool: string, requests: Request[]) =>
  invoke(who, pool, "submit", submitArgs(who, requests));
export const prepareSubmit = (who: Keypair, pool: string, requests: Request[]) =>
  prepare(who, pool, "submit", submitArgs(who, requests));

export async function attempt(
  steps: Step[], step: string, action: () => Promise<{ hash: string; ledger?: number }>,
): Promise<boolean> {
  let result: Step;
  try {
    const { hash: tx, ledger } = await action();
    result = { step, ok: true, tx, ledger };
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    result = { step, ok: false, error: text.match(/Error\(\w+, #?\w+\)/)?.[0] ?? text.slice(0, 200) };
    if (e instanceof TransactionFailed) result = { ...result, tx: e.hash, ledger: e.ledger };
  }
  steps.push(result);
  console.log(result.ok ? "ok     " : "refused", step, [result.error, result.tx].filter(Boolean).join(" "));
  return result.ok;
}

export const reserveOf = (reader: Keypair, pool: string, asset: string) =>
  read<Reserve>(reader, pool, "get_reserve", { asset });

export async function books(reader: Keypair, pool: string, asset: string) {
  const [{ data }, real] = await Promise.all([
    reserveOf(reader, pool, asset),
    read<bigint>(reader, asset, "balance", { id: pool }),
  ]);
  const expected = (data.b_supply * data.b_rate - data.d_supply * data.d_rate) / RATE_SCALE;
  return { expected, real };
}

async function position(reader: Keypair, pool: string, who: string, asset: string) {
  const [{ config, data }, positions] = await Promise.all([
    reserveOf(reader, pool, asset),
    read<Positions>(reader, pool, "get_positions", { address: who }),
  ]);
  return {
    collateral: ((new Map(positions.collateral).get(config.index) ?? 0n) * data.b_rate) / RATE_SCALE,
    debt: ((new Map(positions.liabilities).get(config.index) ?? 0n) * data.d_rate) / RATE_SCALE,
  };
}
export const collateralOf = async (reader: Keypair, pool: string, who: string, asset: string) =>
  (await position(reader, pool, who, asset)).collateral;
export const debtOf = async (reader: Keypair, pool: string, who: string, asset: string) =>
  (await position(reader, pool, who, asset)).debt;
