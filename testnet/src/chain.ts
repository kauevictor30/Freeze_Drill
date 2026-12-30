// Acesso à testnet: contas descartáveis, envio de transações e registro do que foi publicado.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  Address, Asset, BASE_FEE, Contract, Horizon, Keypair, Networks, Operation, TransactionBuilder,
  contract, hash, rpc, xdr,
} from "@stellar/stellar-sdk";

/** `STELLAR_NETWORK=local` usa a rede do Docker (`stellar container start local`), sem publicar nada. */
const LOCAL = process.env.STELLAR_NETWORK === "local";
export const NETWORK = LOCAL ? "local" : "testnet";
export const RPC_URL = LOCAL ? "http://localhost:8000/rpc" : "https://soroban-testnet.stellar.org";
export const PASSPHRASE = LOCAL ? Networks.STANDALONE : Networks.TESTNET;
export const server = new rpc.Server(RPC_URL, { allowHttp: LOCAL });
export const horizon = new Horizon.Server(
  LOCAL ? "http://localhost:8000" : "https://horizon-testnet.stellar.org", { allowHttp: LOCAL },
);

/** Unidade de 7 casas decimais usada pelos ativos clássicos. */
export const units = (n: number): bigint => BigInt(Math.round(n * 1e7));

export const ROLES = ["admin", "issuer", "lender", "borrower", "liquidator", "blockedLiquidator", "oracle"] as const;
export type Role = (typeof ROLES)[number];
export type Accounts = Record<Role, Keypair>;

const root = new URL("../", import.meta.url);
const KEYS_FILE = new URL(`.keys/${NETWORK}.json`, root);
const DEPLOY_FILE = new URL(`deployments/${NETWORK}.json`, root);

export async function loadAccounts(): Promise<Accounts> {
  const secrets: Partial<Record<Role, string>> =
    existsSync(KEYS_FILE) ? JSON.parse(readFileSync(KEYS_FILE, "utf8")) : {};
  for (const role of ROLES) secrets[role] ??= Keypair.random().secret();
  mkdirSync(new URL(".", KEYS_FILE), { recursive: true });
  writeFileSync(KEYS_FILE, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  const accounts = Object.fromEntries(
    ROLES.map((r) => [r, Keypair.fromSecret(secrets[r]!)]),
  ) as Accounts;
  await Promise.all(ROLES.map((r) => fundIfMissing(accounts[r].publicKey())));
  return accounts;
}

async function fundIfMissing(id: string): Promise<void> {
  try {
    await server.getAccount(id);
  } catch (e) {
    if (!/not found/i.test(String(e))) throw e; // rede fora do ar não é conta inexistente
    await horizon.friendbot(id).call();
  }
}

export interface Deployment {
  network: "testnet" | "local";
  contracts: Record<string, string>;
  /** Conta que assina os relatórios no contrato de registro. */
  registryAuthor?: string;
  wasm: Record<string, string>;
  pools: PoolRecord[];
}
export interface PoolRecord {
  id: string;
  createdAt: string;
  txs: Record<string, string>;
}

export function readDeployment(): Deployment {
  if (!existsSync(DEPLOY_FILE)) return { network: NETWORK, contracts: {}, wasm: {}, pools: [] };
  return JSON.parse(readFileSync(DEPLOY_FILE, "utf8")) as Deployment;
}
export function writeDeployment(d: Deployment): void {
  writeFileSync(DEPLOY_FILE, JSON.stringify(d, null, 2) + "\n");
}

const clientOptions = (signer: Keypair) => ({
  rpcUrl: RPC_URL,
  allowHttp: LOCAL,
  networkPassphrase: PASSPHRASE,
  publicKey: signer.publicKey(),
  ...contract.basicNodeSigner(signer, PASSPHRASE),
});

type Method = (args?: object) => Promise<contract.AssembledTransaction<unknown>>;

/** A transação passou na simulação, mas falhou na rede. */
export class TransactionFailed extends Error {
  readonly hash: string;
  readonly ledger: number;
  constructor(hash: string, ledger: number, reason: string) {
    super(`${reason || "transaction failed"} in transaction ${hash}. To see why: sororewind ${hash} --network ${NETWORK}`);
    this.hash = hash;
    this.ledger = ledger;
  }
}

/** Primeiro erro de contrato nos eventos de diagnóstico, no formato que a simulação usa. */
function contractError(events: xdr.DiagnosticEvent[] = []): string {
  for (const event of events) {
    for (const topic of event.event.body.v0.topics) {
      if (topic.type === "scvError" && topic.error.type === "sceContract") {
        return `Error(Contract, #${topic.error.contractCode})`;
      }
    }
  }
  return "";
}

export interface Sent<T> { result: T; hash: string; ledger?: number }

/** Assina e envia uma chamada já simulada. */
export async function send<T>(tx: contract.AssembledTransaction<unknown>): Promise<Sent<T>> {
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash ?? "";
  const done = sent.getTransactionResponse;
  if (done?.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new TransactionFailed(hash, done.ledger, contractError(done.diagnosticEventsXdr));
  }
  return { result: sent.result as T, hash, ledger: done && "ledger" in done ? done.ledger : undefined };
}

/** Simula a chamada sem enviar. Falha se a rede recusar. */
export async function prepare(
  signer: Keypair, contractId: string, method: string, args?: object,
): Promise<contract.AssembledTransaction<unknown>> {
  const client = await contract.Client.from({ contractId, ...clientOptions(signer) });
  const fn = (client as unknown as Record<string, Method>)[method];
  if (!fn) throw new Error(`${contractId} não tem o método ${method}`);
  return fn(args);
}

/** Chama um método, assina com `signer` e devolve o resultado, o hash e o ledger. */
export async function invoke<T = unknown>(
  signer: Keypair, contractId: string, method: string, args?: object,
): Promise<Sent<T>> {
  return send<T>(await prepare(signer, contractId, method, args));
}

/** Lê sem enviar transação. */
export async function read<T = unknown>(
  reader: Keypair, contractId: string, method: string, args?: object,
): Promise<T> {
  const client = await contract.Client.from({ contractId, ...clientOptions(reader) });
  const fn = (client as unknown as Record<string, Method>)[method];
  if (!fn) throw new Error(`${contractId} não tem o método ${method}`);
  return (await fn(args)).result as T;
}

/** Publica uma instância de um wasm que já está na rede. */
export async function deployFromHash(
  deployer: Keypair, wasmHash: string, salt: Buffer, args: object | null,
): Promise<string> {
  const tx = await contract.Client.deploy(args as never, {
    ...clientOptions(deployer), wasmHash: Buffer.from(wasmHash, "hex"), salt,
  });
  const { result } = await send<contract.Client>(tx);
  return result.options.contractId;
}

/** Endereço que `deployFromHash` vai gerar, conhecido antes da publicação. */
export function futureContractId(deployer: string, salt: Buffer): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(PASSPHRASE)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployer).toScAddress(), salt,
        }),
      ),
    }),
  );
  return Address.contract(hash(preimage.toXDR())).toString();
}

/** Envia uma única operação de contrato assinada por `source`. */
async function sendContractOp(source: Keypair, op: xdr.Operation, what: string): Promise<void> {
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(60).build();
  const ready = await server.prepareTransaction(tx);
  ready.sign(source);
  const sent = await server.sendTransaction(ready);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== "SUCCESS") throw new Error(`${what}: ${done.status} (${sent.hash})`);
}

const exists = async (key: xdr.LedgerKey): Promise<boolean> =>
  (await server.getLedgerEntries(key)).entries.length > 0;

export const wasmExists = (wasmHash: string): Promise<boolean> =>
  exists(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, "hex") })));

export const contractExists = (id: string): Promise<boolean> => exists(new Contract(id).getFootprint());

/** Envia o wasm à rede e devolve o hash. */
export async function uploadWasm(source: Keypair, wasm: Buffer): Promise<string> {
  await sendContractOp(source, Operation.uploadContractWasm({ wasm }), "envio do wasm");
  return Buffer.from(hash(wasm)).toString("hex");
}

export async function classic(
  source: Keypair, ops: xdr.Operation[], cosigners: Keypair[] = [],
): Promise<string> {
  const account = await horizon.loadAccount(source.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 10), networkPassphrase: PASSPHRASE,
  });
  for (const op of ops) builder.addOperation(op);
  const tx = builder.setTimeout(60).build();
  tx.sign(source, ...cosigners);
  return (await horizon.submitTransaction(tx)).hash;
}

/** Publica o SAC do ativo, se ainda não existir, e devolve o endereço. */
export async function deploySac(source: Keypair, asset: Asset): Promise<string> {
  const id = asset.contractId(PASSPHRASE);
  try {
    await server.getContractData(id, xdr.ScVal.scvLedgerKeyContractInstance());
    return id;
  } catch {
    await sendContractOp(
      source, Operation.createStellarAssetContract({ asset }), `SAC de ${asset.getCode()}`,
    );
    return id;
  }
}
