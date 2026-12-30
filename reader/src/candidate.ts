// Acrescenta à configuração de um pool um token que ainda não está nele.
import { Asset, StrKey } from "@stellar/stellar-sdk";
import type { Net } from "./network.ts";
import { issuerPowers, poolBalance } from "./pool.ts";

const MESSAGES = {
  invalid_candidate: "the token must be written as CODE:ISSUER",
  invalid_price: "the price must be above 0, in dollars, with up to 7 decimals",
  candidate_in_pool: "the pool already has this token",
  candidate_not_found: "this token does not exist on the network",
} as const;
export type CandidateCode = keyof typeof MESSAGES;
export const CANDIDATE_CODES = Object.keys(MESSAGES) as CandidateCode[];

export class CandidateError extends Error {
  readonly code: CandidateCode;
  constructor(code: CandidateCode) { super(MESSAGES[code]); this.code = code; }
}

export interface Candidate { token: string; price: string }

/**
 * Parâmetros da reserva do candidato. O fator de garantia fica em zero de propósito: quem testa
 * escolhe o valor. Os juros não afetam o resultado, porque no teste ninguém pega o candidato emprestado.
 */
export const CANDIDATE_CONFIG = {
  c_factor: 0, l_factor: 0, decimals: 7, enabled: true,
  util: 8_000_000, max_util: 9_500_000,
  r_base: 50_000, r_one: 500_000, r_two: 1_000_000, r_three: 10_000_000, reactivity: 20,
  supply_cap: (2n ** 127n - 1n).toString(),
};

export function parseToken(token: string): Asset {
  const [code = "", issuer = "", ...rest] = token.split(":");
  if (rest.length || !/^[A-Za-z0-9]{1,12}$/.test(code) || !StrKey.isValidEd25519PublicKey(issuer)) {
    throw new CandidateError("invalid_candidate");
  }
  return new Asset(code, issuer);
}

/** Preço em dólares como inteiro, com as casas decimais do oráculo do pool. */
export function scalePrice(price: string, decimals: number): bigint {
  const [, whole, fraction = ""] = price.match(/^(\d{1,9})(?:\.(\d{1,7}))?$/) ?? [];
  if (whole === undefined) throw new CandidateError("invalid_price");
  const scaled = BigInt(whole + fraction.padEnd(decimals, "0").slice(0, decimals));
  if (scaled === 0n) throw new CandidateError("invalid_price");
  return scaled;
}

async function exists(net: Net, asset: Asset): Promise<boolean> {
  const query = new URLSearchParams({ asset_code: asset.getCode(), asset_issuer: asset.getIssuer()! });
  const res = await fetch(`${net.horizon}/assets?${query}`);
  if (!res.ok) throw new Error(`Horizon ${res.status} para o token ${asset.toString()}`);
  const { _embedded } = (await res.json()) as { _embedded: { records: unknown[] } };
  return _embedded.records.length > 0;
}

/** Recebe a configuração que `readPool` devolve e a devolve com o candidato no fim da lista. */
export async function withCandidate(net: Net, config: string, { token, price }: Candidate): Promise<string> {
  const asset = parseToken(token);
  const pool = JSON.parse(config) as { pool: string; oracleDecimals: number; reserves: { asset: string }[] };
  const scaled = scalePrice(price, pool.oracleDecimals);
  const id = asset.contractId(net.passphrase);
  if (pool.reserves.some((r) => r.asset === id)) throw new CandidateError("candidate_in_pool");
  if (!(await exists(net, asset))) throw new CandidateError("candidate_not_found");

  const issuer = asset.getIssuer()!;
  // Alguém pode já ter enviado o token ao pool, e a marca de confisco desse saldo é a que vale.
  const [powers, balance] = await Promise.all([issuerPowers(net, issuer), poolBalance(net, pool.pool, id)]);
  pool.reserves.push({
    asset: id, code: asset.getCode(), issuer, native: false, candidate: true, powers,
    price: scaled.toString(), priceTimestamp: null,
    config: { ...CANDIDATE_CONFIG, index: pool.reserves.length },
    supplied: "0", borrowed: "0",
    poolBalance: balance && { ...balance, amount: balance.amount.toString() },
  } as { asset: string });
  return JSON.stringify(pool, null, 2);
}
