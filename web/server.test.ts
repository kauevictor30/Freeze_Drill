import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { scalePrice } from "../reader/src/candidate.ts";
import { ERROR_CODES, app } from "./server.ts";

let base = "";
before(() => new Promise<void>((done) => {
  app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`; done(); });
}));
after(() => { app.close(); });

interface Pool { network: string; pool: string; reserves: { asset: string; code: string }[] }
const post = (body: unknown) => fetch(`${base}/api/simulate`, { method: "POST", body: JSON.stringify(body) });
async function exampleRequest() {
  const pool = await (await fetch(`${base}/api/example`)).json() as Pool;
  const id = (code: string) => pool.reserves.find((r) => r.code === code)!.asset;
  return { network: pool.network, pool: pool.pool, asset: id("RWATEST"), debt: id("USDC"), sizeUsd: 100_000, cFactor: 0.75 };
}

test("o exemplo gera um relatório reproduzível, sem usar a rede", async () => {
  const body = await exampleRequest();
  const [a, b] = await Promise.all([post(body), post(body)].map(async (r) => (await r).text()));
  assert.equal(a, b);
  const report = JSON.parse(a!);
  const failed = report.scenarios.filter((s: { outcome: { failures: string[] } }) => s.outcome.failures.length);
  assert.deepEqual(failed.map((s: { event: string }) => s.event), ["freeze_pool", "clawback_pool", "unauthorized_liquidator"]);
  // O arquivo do comando e o da página têm de ser iguais, ou o hash registrado não bate.
  const config = readFileSync(new URL("../engine/configs/testnet-rwa.json", import.meta.url));
  assert.equal(report.configSha256, createHash("sha256").update(config).digest("hex"));
});

test("recusa simulações além do limite e volta a aceitar depois", async () => {
  const body = await exampleRequest();
  const statuses = await Promise.all(Array.from({ length: 12 }, async () => (await post(body)).status));
  assert.deepEqual([...new Set(statuses)].sort(), [200, 503]);
  assert.equal((await post(body)).status, 200);
});

test("recusa entradas inválidas com uma explicação", async () => {
  const good = await exampleRequest();
  const bad = [
    { ...good, network: "local" }, { ...good, pool: "../../etc/passwd" }, { ...good, asset: "--help" },
    { ...good, sizeUsd: 1.5 }, { ...good, sizeUsd: 1 }, { ...good, cFactor: 0 }, { ...good, cFactor: "0.75" },
    { ...good, debt: good.asset }, null, [],
  ];
  for (const body of bad) {
    const res = await post(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(((await res.json()) as { error: { code: string } }).error.code);
  }
  assert.equal((await fetch(`${base}/api/simulate`, { method: "POST", body: "x".repeat(5_000) })).status, 400);
  assert.equal((await fetch(`${base}/api/record?hash=zz`)).status, 400);
});

test("sugere um teto de depósito que cabe no fundo de proteção", async () => {
  const response = await fetch(`${base}/api/cap`, { method: "POST", body: JSON.stringify(await exampleRequest()) });
  assert.equal(response.status, 200);
  const { suggestion, backstopAvailableUsd } = await response.json() as { suggestion: { kind: string; sizeUsd: number; worstLossUsd: string }; backstopAvailableUsd: string };
  assert.equal(suggestion.kind, "limit");
  assert.ok(Number(suggestion.worstLossUsd) <= Number(backstopAvailableUsd));
  assert.equal((await fetch(`${base}/api/cap`, { method: "POST", body: "{}" })).status, 400);
});

test("recusa um token candidato inválido antes de consultar a rede", async () => {
  const { network, pool, ...rest } = await exampleRequest();
  const token = `NEWRWA:${"G" + "A".repeat(51) + "AWHF"}`;
  const cases = [
    ["NEWRWA", "1", "invalid_candidate"], ["NEWRWA:GABC", "1", "invalid_candidate"], [`LONGERTHAN12X${token.slice(6)}`, "1", "invalid_candidate"],
    [token, "0", "invalid_price"], [token, "-1", "invalid_price"], [token, "1e3", "invalid_price"], [token, "0.00000001", "invalid_price"],
    ["RWATEST:GAMJZ4CLQCSXQIY63BQSKLY45LTXWD5KKM7365XUJQUJ6AY3RIY2EI4S", "0.1", "candidate_in_pool"],
  ];
  for (const [candidate, price, code] of cases as [string, string, string][]) {
    const read = await fetch(`${base}/api/pool?${new URLSearchParams({ network, pool, candidate, price })}`);
    for (const res of [read, await post({ network, pool, ...rest, candidate, price })]) {
      assert.equal(res.status, 400, `${candidate} ${price}`);
      assert.deepEqual(await res.json(), { error: { code } });
    }
  }
});

test("o preço do candidato usa as casas decimais do oráculo", () => {
  assert.equal(scalePrice("1.05", 7), 10_500_000n);
  assert.equal(scalePrice("1.05", 14), 105_000_000_000_000n);
  assert.equal(scalePrice("100", 2), 10_000n);
  assert.throws(() => scalePrice("0.001", 2), { code: "invalid_price" });
});

test("só serve os arquivos da página", async () => {
  assert.equal((await fetch(`${base}/`)).status, 200);
  for (const path of ["/server.ts", "/..%2f..%2ftestnet/.keys/testnet.json", "/api/nada"]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

test("a recusa do motor chega à página com código e valores", async () => {
  const good = await exampleRequest();
  const refusal = async (change: object) => (await (await post({ ...good, ...change })).json() as { error: object }).error;
  assert.deepEqual(await refusal({ debt: good.asset }), { code: "same_asset" });
  assert.deepEqual(await refusal({ asset: good.pool }), { code: "asset_not_in_pool", asset: good.pool, options: "USDC, RWATEST" });
});

test("todo código de erro tem texto", async () => {
  const { TEXT } = await import("./public/text.js" as string);
  const source = readFileSync(new URL("../engine/src/refusal.rs", import.meta.url), "utf8");
  const variants = source.match(/pub enum Refusal \{\n([\s\S]+?)\n\}/)![1]!.match(/^ {4}\w+/gm)!;
  const engine = variants.map((v) => v.trim().replace(/(?<!^)[A-Z]/g, "_$&").toLowerCase());
  assert.ok(engine.includes("above_supply_cap"));
  assert.deepEqual(Object.keys(TEXT.en.errors).sort(), [...ERROR_CODES, ...engine].sort());
});

test("todo tipo de teto sugerido tem texto", async () => {
  const { TEXT } = await import("./public/text.js" as string);
  const source = readFileSync(new URL("../engine/src/cap.rs", import.meta.url), "utf8");
  const kinds = [...source.match(/pub enum Suggestion \{\n([\s\S]+?)\n\}/)![1]!.matchAll(/^ {4}([A-Z]\w+)/gm)]
    .map(([, name]) => name!.replace(/(?<!^)[A-Z]/g, "_$&").toLowerCase());
  assert.deepEqual([...Object.keys(TEXT.en.caps), "not_needed"].sort(), kinds.sort());
});

test("todo saque recusado no exemplo tem explicação", async () => {
  const { TEXT } = await import("./public/text.js" as string);
  const report = await (await post(await exampleRequest())).json() as {
    scenarios: { outcome: { carefulLiquidator: { withdrawError?: string } } }[];
  };
  const codes = report.scenarios.flatMap((s) => s.outcome.carefulLiquidator.withdrawError?.match(/#\d+/)?.[0] ?? []);
  assert.deepEqual([...new Set(codes)].sort(), Object.keys(TEXT.en.refusals).sort());
});

test("as duas línguas têm as mesmas chaves", async () => {
  const { TEXT } = await import("./public/text.js" as string);
  const keys = (o: object, prefix = ""): string[] => Object.entries(o).flatMap(([k, v]) =>
    typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}:${typeof v}`]).sort();
  assert.deepEqual(keys(TEXT.pt), keys(TEXT.en));
});
