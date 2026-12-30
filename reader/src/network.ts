// Consultas à rede sem enviar transações.
import {
  Account, Address, Contract, Networks, StrKey, TransactionBuilder, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";

const NETWORKS = {
  mainnet: {
    rpc: ["https://mainnet.sorobanrpc.com", "https://rpc.lightsail.network", "https://soroban-rpc.mainnet.stellar.gateway.fm"], passphrase: Networks.PUBLIC,
    horizon: "https://horizon.stellar.org",
  },
  testnet: {
    rpc: ["https://soroban-testnet.stellar.org"], passphrase: Networks.TESTNET,
    horizon: "https://horizon-testnet.stellar.org",
  },
  local: {
    rpc: ["http://localhost:8000/rpc"], passphrase: Networks.STANDALONE,
    horizon: "http://localhost:8000",
  },
} as const;

export type NetworkName = keyof typeof NETWORKS;
export const isNetwork = (name: string): name is NetworkName => Object.hasOwn(NETWORKS, name);

export interface Net { name: NetworkName; server: rpc.Server; passphrase: string; horizon: string }

/** Endereços de RPC em ordem de preferência. `MAINNET_RPC_URL` e `TESTNET_RPC_URL` passam na frente. */
export function rpcUrls(name: NetworkName, env = process.env): string[] {
  const own = env[`${name.toUpperCase()}_RPC_URL`];
  return [...(own ? [own] : []), ...NETWORKS[name].rpc];
}

export function connect(name: NetworkName, url = rpcUrls(name)[0]!): Net {
  const { passphrase, horizon } = NETWORKS[name];
  return { name, server: new rpc.Server(url, { allowHttp: url.startsWith("http://") }), passphrase, horizon };
}

export class NetworkUnavailable extends Error {}

/** Conecta ao primeiro RPC que responde e que é mesmo da rede pedida. */
export async function connectWorking(name: NetworkName, urls = rpcUrls(name)): Promise<Net> {
  const failures: string[] = [];
  for (const url of urls) {
    const net = connect(name, url);
    try {
      const { passphrase } = await withTimeout(net.server.getNetwork(), 8_000);
      if (passphrase === net.passphrase) return net;
      failures.push("RPC de outra rede");
    } catch (e) {
      failures.push(String(e));
    }
  }
  throw new NetworkUnavailable(`nenhum RPC de ${name} respondeu: ${failures.join("; ")}`);
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`sem resposta em ${ms} ms`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** A rede falhou, em vez de responder que o endereço não serve. */
export function isNetworkFailure(e: unknown): boolean {
  if (e instanceof NetworkUnavailable) return true;
  // O fetch não dá código estável quando a conexão falha, só esta mensagem.
  const { message = "", response } = e as { message?: string; response?: { status?: number } };
  return (response?.status ?? 0) >= 429 || /fetch failed|timeout|429|Too Many|Horizon 5\d\d/i.test(message);
}

// Conta inexistente: a simulação não confere saldo nem sequência.
const reader = () => new Account(StrKey.encodeEd25519PublicKey(Buffer.alloc(32)), "0");

/** Repete só quando o RPC público limita a taxa. */
export async function withRetry<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (e) {
      if (attempt === 6 || !/429|Too Many/i.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
}

export async function call<T>(net: Net, id: string, method: string, ...args: xdr.ScVal[]): Promise<T> {
  const tx = new TransactionBuilder(reader(), { fee: "100", networkPassphrase: net.passphrase })
    .addOperation(new Contract(id).call(method, ...args)).setTimeout(60).build();
  const sim = await withRetry(() => net.server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} em ${id}: ${sim.error}`);
  return scValToNative(sim.result!.retval) as T;
}

/** Valor de uma entrada de dados de contrato, ou null se ela não existir. */
export async function contractValue(net: Net, id: string, key: xdr.ScVal): Promise<xdr.ScVal | null> {
  try {
    const { val } = await withRetry(() => net.server.getContractData(id, key, rpc.Durability.Persistent));
    return val.type === "contractData" ? val.contractData.val : null;
  } catch (e) {
    if ((e as { code?: number }).code === 404) return null;
    throw e;
  }
}

export const address = (id: string) => new Address(id).toScVal();
