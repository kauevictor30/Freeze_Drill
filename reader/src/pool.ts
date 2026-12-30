// Lê a configuração de um pool Blend v2 e os poderes de cada emissor.
import { StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import { type Net, address, call, contractValue } from "./network.ts";

interface Powers { authRequired: boolean; authRevocable: boolean; clawbackEnabled: boolean }

export async function issuerPowers(net: Net, issuer: string): Promise<Powers> {
  const res = await fetch(`${net.horizon}/accounts/${issuer}`);
  if (!res.ok) throw new Error(`Horizon ${res.status} para o emissor ${issuer}`);
  const { flags } = (await res.json()) as { flags: Record<string, boolean> };
  return {
    authRequired: flags.auth_required!, authRevocable: flags.auth_revocable!,
    clawbackEnabled: flags.auth_clawback_enabled!,
  };
}

/** Saldo do pool no SAC. `clawback` é gravado quando o saldo nasce e vale mais que a flag atual. */
export async function poolBalance(net: Net, pool: string, asset: string) {
  const key = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), address(pool)]);
  const value = await contractValue(net, asset, key);
  if (!value) return null; // o pool nunca recebeu este ativo
  const { amount, authorized, clawback } = scValToNative(value) as
    { amount: bigint; authorized: boolean; clawback: boolean };
  return { amount, authorized, clawback };
}

interface Reserve {
  config: Record<string, number | bigint | boolean>;
  data: { b_rate: bigint; d_rate: bigint; b_supply: bigint; d_supply: bigint };
}

async function readReserve(net: Net, pool: string, asset: string, oracle: string) {
  const RATE = 10n ** 12n;
  const [name, reserve, price] = await Promise.all([
    call<string>(net, asset, "name"),
    call<Reserve>(net, pool, "get_reserve", address(asset)),
    call<{ price: bigint; timestamp: bigint } | null>(
      net, oracle, "lastprice", xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), address(asset)]),
    ),
  ]);
  const [code, issuer] = name.split(":");
  const classic = issuer !== undefined && StrKey.isValidEd25519PublicKey(issuer);
  const native = name === "native";
  const [powers, balance] = await Promise.all([
    classic ? issuerPowers(net, issuer) : null,
    classic || native ? poolBalance(net, pool, asset) : null,
  ]);
  const { b_supply, b_rate, d_supply, d_rate } = reserve.data;
  return {
    asset, code: native ? "XLM" : code, issuer: classic ? issuer : null, native, powers,
    price: price?.price ?? null,
    priceTimestamp: price ? Number(price.timestamp) : null,
    config: reserve.config,
    supplied: (b_supply * b_rate) / RATE,
    borrowed: (d_supply * d_rate) / RATE,
    poolBalance: balance,
  };
}

/** Devolve a configuração em JSON, no formato que `engine/` recebe. */
export async function readPool(net: Net, pool: string): Promise<string> {
  const [config, reserveList, ledger, instance] = await Promise.all([
    call<{ oracle: string; bstop_rate: number; max_positions: number; min_collateral: bigint; status: number }>(net, pool, "get_config"),
    call<string[]>(net, pool, "get_reserve_list"),
    net.server.getLatestLedger(),
    contractValue(net, pool, xdr.ScVal.scvLedgerKeyContractInstance()),
  ]);
  if (instance?.type !== "scvContractInstance") throw new Error(`${pool} não existe em ${net.name}`);
  const { executable, storage } = instance.instance;
  if (executable.type !== "contractExecutableWasm") throw new Error(`${pool} não é um pool`);
  const stored = (key: string): string => {
    const entry = storage?.find((s) => scValToNative(s.key) === key);
    if (!entry) throw new Error(`${pool} não tem o campo ${key}; é um pool Blend v2?`);
    return scValToNative(entry.val) as string;
  };
  const backstop = stored("Backstop");

  const [oracleDecimals, backstopData] = await Promise.all([
    call<number>(net, config.oracle, "decimals"),
    call<{ tokens: bigint; q4w_pct: bigint; token_spot_price: bigint }>(net, backstop, "pool_data", address(pool)),
  ]);
  const reserves = [];
  for (const asset of reserveList) reserves.push(await readReserve(net, pool, asset, config.oracle));

  const result = {
    schema: 1, network: net.name, pool, name: stored("Name"),
    ledger: ledger.sequence, poolWasm: Buffer.from(executable.wasmHash.toBytes()).toString("hex"),
    status: config.status, oracleDecimals, backstopTakeRate: config.bstop_rate,
    maxPositions: config.max_positions, minCollateral: config.min_collateral,
    // LP × preço à vista, em USDC com 7 casas.
    backstopUsdc: (backstopData.tokens * backstopData.token_spot_price) / 10n ** 7n,
    backstopQueuedPct: Number(backstopData.q4w_pct) / 1e7,
    reserves,
  };
  return JSON.stringify(result, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}
