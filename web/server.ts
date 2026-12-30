// Serve a página e liga o leitor ao motor. Não guarda chaves nem envia transações.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { type IncomingMessage, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CANDIDATE_CODES, type Candidate, CandidateError, parseToken, scalePrice, withCandidate } from "../reader/src/candidate.ts";
import { connect, connectWorking, isNetworkFailure } from "../reader/src/network.ts";
import { readPool } from "../reader/src/pool.ts";
import { findRecord } from "../reader/src/registry.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const ENGINE = here("../engine/target/release/simulado");
const FILES: Record<string, [string, string]> = {
  "/": ["public/index.html", "text/html"],
  "/app.js": ["public/app.js", "text/javascript"],
  "/text.js": ["public/text.js", "text/javascript"],
  "/style.css": ["public/style.css", "text/css"],
};
const CACHE_MS = 10 * 60_000;
const MAX_CACHED = 50;
const MAX_BODY = 4_096;
/** Quantas simulações, e quantas leituras da rede, rodam ao mesmo tempo. */
const MAX_RUNNING = 4;

/** Códigos de erro da API. O texto de cada um, e o das recusas do motor, está em `public/text.js`. */
export const ERROR_CODES = [
  "invalid_network", "invalid_pool", "unreadable_pool", "network_unavailable", "invalid_asset", "invalid_size", "invalid_factor",
  "invalid_hash", "body_too_large", "invalid_json", "busy", "internal", ...CANDIDATE_CODES,
] as const;
interface ErrorBody { code: string; [value: string]: unknown }

/** Pedido recusado. O corpo leva um código, e a página escolhe o texto na língua da pessoa. */
class Refused extends Error {
  readonly body: ErrorBody;
  constructor(body: ErrorBody) { super(body.code); this.body = body; }
}
const refuse = (code: (typeof ERROR_CODES)[number]) => new Refused({ code });

/** Recusa trabalho novo quando já há `MAX_RUNNING` em andamento, em vez de sobrecarregar a máquina. */
function limiter() {
  let running = 0;
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (running >= MAX_RUNNING) throw refuse("busy");
    running++;
    try {
      return await work();
    } finally {
      running--;
    }
  };
}
const reading = limiter();
const simulating = limiter();

// A simulação usa exatamente a configuração que a pessoa viu na tela.
const configs = new Map<string, { json: string; expires: number }>();
interface Target { network: "mainnet" | "testnet"; pool: string; candidate?: Candidate }
const keyOf = ({ network, pool, candidate }: Target) =>
  [network, pool, ...(candidate ? [candidate.token, candidate.price] : [])].join(" ");
function remember(target: Target, json: string): void {
  if (configs.size >= MAX_CACHED) configs.delete(configs.keys().next().value!);
  configs.set(keyOf(target), { json, expires: Date.now() + CACHE_MS });
}

function targetOf({ network, pool, candidate, price }: Record<string, unknown>): Target {
  if (network !== "mainnet" && network !== "testnet") throw refuse("invalid_network");
  if (typeof pool !== "string" || !/^C[A-Z2-7]{55}$/.test(pool)) throw refuse("invalid_pool");
  if (candidate === undefined) return { network, pool };
  if (typeof candidate !== "string") throw refuse("invalid_candidate");
  if (typeof price !== "string") throw refuse("invalid_price");
  parseToken(candidate);
  scalePrice(price, 7);
  return { network, pool, candidate: { token: candidate, price } };
}

async function config(target: Target): Promise<string> {
  const { network, pool, candidate } = target;
  const cached = configs.get(keyOf(target));
  if (cached && cached.expires > Date.now()) return cached.json;
  const listed = candidate && await config({ network, pool });
  const json = await reading(async () => {
    try {
      const net = await connectWorking(network);
      return candidate ? await withCandidate(net, listed!, candidate) : await readPool(net, pool);
    } catch (e) {
      if (e instanceof CandidateError) throw e;
      console.error(e);
      throw refuse(isNetworkFailure(e) ? "network_unavailable" : "unreadable_pool");
    }
  });
  remember(target, json);
  return json;
}

async function example(): Promise<string> {
  const json = await readFile(here("../engine/configs/testnet-rwa.json"), "utf8");
  const { network, pool } = JSON.parse(json) as Target;
  remember({ network, pool }, json);
  return json;
}

async function simulate(body: Record<string, unknown>, ...mode: string[]): Promise<string> {
  const target = targetOf(body);
  const { asset, debt, sizeUsd, cFactor } = body;
  if (![asset, debt].every((id) => typeof id === "string" && /^C[A-Z2-7]{55}$/.test(id))) throw refuse("invalid_asset");
  if (!Number.isInteger(sizeUsd) || (sizeUsd as number) < 100 || (sizeUsd as number) > 1e9) throw refuse("invalid_size");
  if (typeof cFactor !== "number" || !(cFactor > 0 && cFactor <= 1)) throw refuse("invalid_factor");
  const json = await config(target);
  const dir = await mkdtemp(join(tmpdir(), "simulado-"));
  try {
    const file = join(dir, "pool.json");
    await writeFile(file, json);
    const { stdout } = await promisify(execFile)(ENGINE, [
      file, "--asset", asset as string, "--debt", debt as string,
      "--size-usd", String(sizeUsd), "--c-factor", String(cFactor), "--json-errors", ...mode,
    ], { timeout: 30_000 });
    return stdout;
  } catch (e) {
    const refusal = String((e as { stderr?: string }).stderr ?? "").match(/^\{"code":.+\}$/m)?.[0];
    if (refusal) throw new Refused(JSON.parse(refusal) as ErrorBody);
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Procura o hash no contrato publicado pelo autor deste repositório. */
async function record(hash: string | null): Promise<string> {
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) throw refuse("invalid_hash");
  const { contracts, registryAuthor } = JSON.parse(
    await readFile(here("../testnet/deployments/testnet.json"), "utf8"),
  ) as { contracts: Record<string, string>; registryAuthor?: string };
  if (!contracts.registry || !registryAuthor) return JSON.stringify({ available: false });
  const found = await findRecord(connect("testnet"), contracts.registry, registryAuthor, hash);
  return JSON.stringify({ available: true, registry: contracts.registry, author: registryAuthor, record: found });
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > MAX_BODY) throw refuse("body_too_large");
  }
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null) return body as Record<string, unknown>;
  } catch { /* cai no erro abaixo */ }
  throw refuse("invalid_json");
}

async function route(req: IncomingMessage, url: URL): Promise<string | null> {
  const q = url.searchParams;
  switch (`${req.method} ${url.pathname}`) {
    case "GET /api/example": return example();
    case "GET /api/pool": return config(targetOf(Object.fromEntries(q)));
    case "GET /api/record": return record(q.get("hash"));
    case "POST /api/simulate": {
      const body = await readBody(req);
      return simulating(() => simulate(body));
    }
    case "POST /api/cap": {
      const body = await readBody(req);
      return simulating(() => simulate(body, "--suggest-cap"));
    }
    default: return null;
  }
}

export const app = createServer(async (req, res) => {
  const send = (status: number, type: string, body: string | Buffer) => res.writeHead(status, {
    "content-type": `${type}; charset=utf-8`, "cache-control": "no-store",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
  }).end(body);
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const file = req.method === "GET" ? FILES[url.pathname] : undefined;
    if (file) return send(200, file[1], await readFile(here(file[0])));
    const json = await route(req, url);
    return json === null ? send(404, "text/plain", "não encontrado") : send(200, "application/json", json);
  } catch (error) {
    const e = error instanceof CandidateError ? refuse(error.code) : error;
    if (e instanceof Refused) return send(["busy", "network_unavailable"].includes(e.body.code) ? 503 : 400, "application/json", JSON.stringify({ error: e.body }));
    console.error(e);
    return send(500, "application/json", JSON.stringify({ error: { code: "internal" } }));
  }
});

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 4173);
  const host = process.env.HOST ?? "127.0.0.1";
  // Num contêiner o processo é o PID 1, que ignora SIGTERM se ninguém o tratar.
  process.on("SIGTERM", () => process.exit(0));
  app.listen(port, host, () => console.log(`abra http://localhost:${port}`));
}
