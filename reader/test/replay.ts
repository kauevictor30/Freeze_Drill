// RPC e Horizon de mentira, que repetem respostas gravadas da testnet.
// Para gravar de novo: apague `testnet.json` e rode `RECORD=1 npm test`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Networks, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import type { Net } from "../src/network.ts";

const FILE = new URL("./testnet.json", import.meta.url);
const RPC = "https://soroban-testnet.stellar.org";
const HORIZON = "https://horizon-testnet.stellar.org";
const recorded: Record<string, unknown> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};

/** Nome estável do pedido: a transação simulada muda a cada chamada por causa do prazo. */
function keyOf(method: string, params: { transaction?: string; keys?: string[] }): string {
  if (method === "getLedgerEntries") return `entries ${params.keys!.join(" ")}`;
  if (method !== "simulateTransaction") return method;
  const tx = TransactionBuilder.fromXDR(params.transaction!, Networks.TESTNET);
  const [op] = tx.operations as unknown as [{ func: xdr.HostFunction }];
  return `call ${op.func.toXDR("base64")}`;
}

async function answer(key: string, ask: () => Promise<Response>): Promise<unknown> {
  if (!(key in recorded) && process.env.RECORD) {
    const response = await ask();
    recorded[key] = response.ok ? await response.json() : { status: response.status };
    if (key === "getLatestLedger") dropTransactions(recorded[key]);
    writeFileSync(FILE, JSON.stringify(recorded, null, 1) + "\n");
  }
  if (!(key in recorded)) throw new Error(`resposta não gravada: ${key}`);
  return recorded[key];
}

/** O SDK exige um ledger decodificável, mas as transações dele ocupam quase 1 MB. Guarda só o cabeçalho. */
function dropTransactions({ result }: any): void {
  const zeros = (bytes: number) => Buffer.alloc(bytes);
  // Versão 0 e hash, o cabeçalho, e o resto da estrutura vazio.
  const parts = [zeros(4 + 32), Buffer.from(result.headerXdr, "base64"), zeros(4 + 48)];
  result.metadataXdr = Buffer.concat(parts).toString("base64");
}

export type Change = (request: { method: string; params: any }, response: any) => any;

/** Sobe a rede de mentira. `change` troca respostas, para casos que a testnet não oferece. */
export async function replay(change: Change = (_, r) => r): Promise<{ net: Net; url: string; close: () => void }> {
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    try {
      let body: any;
      if (req.method === "GET") {
        const request = { method: "horizon", params: req.url! };
        body = change(request, structuredClone(await answer(req.url!, () => fetch(HORIZON + req.url))));
      } else {
        const { id, method, params } = JSON.parse(text);
        const reply = await answer(keyOf(method, params), () => fetch(RPC, {
          method: "POST", headers: { "content-type": "application/json" }, body: text,
        }));
        body = { ...change({ method, params }, structuredClone(reply)), id };
      }
      res.writeHead(body.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(body));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url, close: () => { server.close(); server.closeAllConnections(); },
    net: { name: "testnet", passphrase: Networks.TESTNET, horizon: url, server: new rpc.Server(url, { allowHttp: true }) },
  };
}
