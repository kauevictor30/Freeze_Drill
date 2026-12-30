import assert from "node:assert/strict";
import { test } from "node:test";
import { Address, xdr } from "@stellar/stellar-sdk";
import { type CandidateCode, withCandidate } from "../src/candidate.ts";
import { NetworkUnavailable, connectWorking, isNetworkFailure, rpcUrls } from "../src/network.ts";
import { readPool } from "../src/pool.ts";
import { type Change, replay } from "./replay.ts";

const POOL = "CBRJXE6R3OTODQRTYVRTB47YVBTDLTKJDFAIYCU4XB7JYLYHJ7NZZZKY";
const RWA = "CDUXVMBYRVYXMCIVUV6JFEMODKYX4AZW4IZDXL5INRMM4NVB76G3CCBV";
const USDC = "CBTZKQGLTMJRRRNEMOEHVTCHADQCPEBP2UWWQLXQ3BBS7VCQLZUSHIBQ";
const BOND = "BONDTEST:GAXALJJ72HSTOBZETML6AKI2HO52PAQ3EDXGILROWZ4PF2S7QCBIOUWY";

interface Reserve {
  asset: string; code: string; issuer: string | null; native: boolean; candidate?: boolean; price: string | null;
  powers: { authRequired: boolean; authRevocable: boolean; clawbackEnabled: boolean } | null;
  poolBalance: { amount: string; clawback: boolean } | null; config: { c_factor: number };
}
interface Pool { name: string; status: number; oracleDecimals: number; poolWasm: string; reserves: Reserve[] }

async function using<T>(change: Change | undefined, work: (r: Awaited<ReturnType<typeof replay>>) => Promise<T>): Promise<T> {
  const r = await replay(change);
  try { return await work(r); } finally { r.close(); }
}
const read = (change?: Change) => using(change, async ({ net }) => JSON.parse(await readPool(net, POOL)) as Pool);
const find = (pool: Pool, asset: string) => pool.reserves.find((r) => r.asset === asset)!;

/** Troca o retorno de uma chamada de contrato. */
const returning = (contract: string, method: string, value: xdr.ScVal, arg?: string): Change => (request, response) => {
  if (request.method !== "simulateTransaction") return response;
  const bytes = Buffer.from(request.params.transaction, "base64");
  const has = (part: Buffer | string) => bytes.includes(part);
  const id = (address: string) => Buffer.from(new Address(address).toBuffer());
  if (has(id(contract)) && has(method) && (!arg || has(id(arg)))) response.result.results[0].xdr = value.toXDR("base64");
  return response;
};

test("lê a configuração, os poderes do emissor e o saldo do pool", async () => {
  const pool = await read();
  assert.equal(pool.name, "Simulado");
  assert.equal(pool.poolWasm, "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e");
  assert.deepEqual(pool.reserves.map((r) => r.code), ["USDC", "RWATEST"]);
  assert.deepEqual(find(pool, RWA).powers, { authRequired: false, authRevocable: true, clawbackEnabled: true });
  assert.equal(find(pool, RWA).poolBalance!.clawback, true);
  assert.equal(find(pool, RWA).price, "1000000");
  assert.deepEqual(find(pool, USDC).powers, { authRequired: false, authRevocable: false, clawbackEnabled: false });
});

test("a marca do saldo não muda quando o emissor desliga o confisco", async () => {
  const pool = await read((request, response) => {
    if (request.method === "horizon" && response.flags) response.flags.auth_clawback_enabled = false;
    return response;
  });
  assert.equal(find(pool, RWA).powers!.clawbackEnabled, false);
  assert.equal(find(pool, RWA).poolBalance!.clawback, true);
});

test("XLM não tem emissor", async () => {
  const xlm = find(await read(returning(USDC, "name", xdr.ScVal.scvString("native"))), USDC);
  assert.deepEqual([xlm.code, xlm.native, xlm.issuer, xlm.powers], ["XLM", true, null, null]);
});

test("token sem emissor clássico fica sem poderes nem saldo", async () => {
  const token = find(await read(returning(USDC, "name", xdr.ScVal.scvString("Some Soroban Token"))), USDC);
  assert.deepEqual([token.native, token.issuer, token.powers, token.poolBalance], [false, null, null, null]);
});

test("token sem preço no oráculo", async () => {
  const oracle = "CBBLRTLTZVNLHVWEVMUAZIK3KIWGJFH2KL6RUEH7CNBV3AHI4LUR5WYT";
  const pool = await read(returning(oracle, "lastprice", xdr.ScVal.scvVoid(), RWA));
  assert.equal(find(pool, RWA).price, null);
  assert.equal(find(pool, USDC).price, "10000000");
});

const withoutBalances: Change = (request, response) => {
  const asksBalance = request.method === "getLedgerEntries" && request.params.keys.some((k: string) => Buffer.from(k, "base64").includes("Balance"));
  if (asksBalance) response.result.entries = [];
  return response;
};

test("pool que nunca recebeu o token", async () => {
  assert.equal(find(await read(withoutBalances), RWA).poolBalance, null);
});

test("recusa um contrato que não é um pool", async () => {
  await using(undefined, ({ net }) => assert.rejects(readPool(net, RWA)));
});

test("acrescenta um candidato sem mexer nos tokens do pool", async () => {
  await using(undefined, async ({ net }) => {
    const before = await readPool(net, POOL);
    const after = JSON.parse(await withCandidate(net, before, { token: BOND, price: "2.50" })) as Pool;
    const added = after.reserves.pop()!;
    assert.deepEqual(after, JSON.parse(before));
    assert.deepEqual([added.code, added.candidate, added.price, added.poolBalance, added.config.c_factor], ["BONDTEST", true, "25000000", null, 0]);
    assert.deepEqual(added.powers, { authRequired: false, authRevocable: true, clawbackEnabled: true });

    const refused = async (token: string, code: CandidateCode) =>
      assert.rejects(withCandidate(net, before, { token, price: "1" }), { code });
    await refused(`NOPE:${BOND.split(":")[1]}`, "candidate_not_found");
    await refused("RWATEST:GAMJZ4CLQCSXQIY63BQSKLY45LTXWD5KKM7365XUJQUJ6AY3RIY2EI4S", "candidate_in_pool");
  });
});

test("passa para o próximo RPC quando o primeiro falha ou é de outra rede", async () => {
  const wrong: Change = (request, response) => {
    if (request.method === "getNetwork") response.result.passphrase = "Public Global Stellar Network ; September 2015";
    return response;
  };
  await using(wrong, (other) => using(undefined, async ({ url }) => {
    const net = await connectWorking("testnet", ["http://127.0.0.1:1", other.url, url]);
    assert.equal(net.server.serverURL.toString().replace(/\/$/, ""), url);
    await assert.rejects(connectWorking("testnet", ["http://127.0.0.1:1", other.url]), NetworkUnavailable);
  }));
});

test("separa rede fora do ar de endereço errado", async () => {
  const { net, close } = await replay();
  close();
  await assert.rejects(readPool(net, POOL), (e) => isNetworkFailure(e));
  await using(undefined, ({ net }) => assert.rejects(readPool(net, RWA), (e) => !isNetworkFailure(e)));
});

test("a variável de ambiente passa na frente dos RPCs públicos", () => {
  const own = "https://meu-rpc.example";
  assert.equal(rpcUrls("mainnet", { MAINNET_RPC_URL: own })[0], own);
  assert.ok(rpcUrls("mainnet", {}).length > 1);
});
