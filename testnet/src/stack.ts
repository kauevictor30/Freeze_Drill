// Publica uma instalação própria da Blend v2 na testnet, uma única vez.
// Os wasms vêm de `wasm/` e são enviados só se a rede não os tiver. O do pool é o mesmo da mainnet.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Asset, AuthClawbackEnabledFlag, AuthRevocableFlag, Operation, hash } from "@stellar/stellar-sdk";
import {
  type Accounts, NETWORK, ROLES, classic, contractExists, deployFromHash, deploySac, futureContractId,
  invoke, loadAccounts, readDeployment, units, uploadWasm, wasmExists, writeDeployment,
} from "./chain.ts";

export const WASM = {
  comet: "5d721fa580714291f6846fc01738e86d70acb47e449ea75312e272a0f7436dd8",
  cometFactory: "bf7adb09076853eb3aa569278754111d86e161e35e7dc6a984ecde2b9d6700ae",
  oracle: "6571dab599a3bc2ee3877d78c1ab8edcfa9eda212e500a67ccbc132decb658cf",
  emitter: "438a5528cff17ede6fe515f095c43c5f15727af17d006971485e52462e7e7b89",
  poolFactory: "31328050548831f63d2b72e37bcfd0bb7371b7907135755dbe09ed434d755ca9",
  backstop: "c1f4502a757e25c611f5a159bc1ab0eef64085adac6c68123dca66e87faffbc2",
  pool: "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e",
};

export const assetsOf = (a: Accounts) => ({
  BLND: new Asset("BLND", a.admin.publicKey()),
  USDC: new Asset("USDC", a.admin.publicKey()),
  RWA: new Asset("RWATEST", a.issuer.publicKey()),
});

/** Envia os wasms que faltam na rede, um por conta para irem em paralelo. */
async function ensureWasms(a: Accounts): Promise<void> {
  const files = Object.entries(WASM).map(([name, expected]) => {
    const wasm = readFileSync(new URL(`../wasm/${name}.wasm`, import.meta.url));
    if (Buffer.from(hash(wasm)).toString("hex") !== expected) {
      throw new Error(`wasm/${name}.wasm is not the expected file (SHA-256 ${expected})`);
    }
    return { name, expected, wasm };
  });
  await Promise.all(files.map(async ({ name, expected, wasm }, i) => {
    if (await wasmExists(expected)) return;
    await uploadWasm(a[ROLES[i % ROLES.length]!], wasm).catch((cause: unknown) => {
      throw new Error(`could not upload wasm/${name}.wasm to ${NETWORK}`, { cause });
    });
    console.log(`wasm enviado: ${name}`);
  }));
}

/** Preços do oráculo de teste, em dólar, na ordem [USDC, RWA]. */
export const PRICES = { usdc: 1, rwa: 0.1 };

async function main(): Promise<void> {
  const d = readDeployment();
  if (d.contracts.backstop) {
    if (!(await contractExists(d.contracts.backstop))) {
      throw new Error(`the contracts in deployments/${NETWORK}.json are no longer on ${NETWORK}. Delete that file and run again`);
    }
    console.log("Instalação já existe:", d.contracts);
    return;
  }
  const a = await loadAccounts();
  await ensureWasms(a);
  const { BLND, USDC, RWA } = assetsOf(a);
  const { admin, issuer, lender, borrower, liquidator } = a;

  // As flags do emissor precisam existir antes da primeira trustline e do primeiro saldo.
  const trust = (who: typeof admin, asset: Asset) =>
    Operation.changeTrust({ asset, source: who.publicKey() });
  await classic(admin, [
    Operation.setOptions({
      source: issuer.publicKey(),
      setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as never,
    }),
    trust(lender, BLND), trust(lender, USDC), trust(lender, RWA),
    trust(borrower, USDC), trust(borrower, RWA),
    trust(liquidator, USDC), trust(liquidator, RWA),
  ], [issuer, lender, borrower, liquidator]);
  console.log("ativos e trustlines prontos");

  const [blnd, usdc, rwa, cometFactory, oracle] = await Promise.all([
    deploySac(issuer, BLND), deploySac(lender, USDC), deploySac(borrower, RWA),
    deployFromHash(admin, WASM.cometFactory, randomBytes(32), null),
    deployFromHash(a.oracle, WASM.oracle, randomBytes(32), null),
  ]);
  console.log("tokens, oráculo e fábrica Comet publicados");

  // Backstop e fábrica de pools apontam um para o outro, então calculo os endereços antes.
  const salts = { backstop: randomBytes(32), poolFactory: randomBytes(32) };
  const backstop = futureContractId(lender.publicKey(), salts.backstop);
  const poolFactory = futureContractId(borrower.publicKey(), salts.poolFactory);
  const stellar = (id: string) => ({ tag: "Stellar", values: [id] });

  const [comet, emitter] = await Promise.all([
    (async () => {
      await invoke(admin, cometFactory, "init", { pool_wasm_hash: Buffer.from(WASM.comet, "hex") });
      const created = await invoke<string>(admin, cometFactory, "new_c_pool", {
        salt: randomBytes(32), controller: admin.publicKey(), tokens: [blnd, usdc],
        weights: [units(0.8), units(0.2)], balances: [units(1000), units(25)],
        swap_fee: units(0.003),
      });
      return created.result;
    })(),
    deployFromHash(issuer, WASM.emitter, randomBytes(32), null),
    (async () => {
      await invoke(a.oracle, oracle, "set_data", {
        admin: a.oracle.publicKey(), base: { tag: "Other", values: ["USD"] },
        assets: [stellar(usdc), stellar(rwa)], decimals: 7, resolution: 300,
      });
    })(),
  ]);

  const [publishedBackstop, publishedFactory] = await Promise.all([
    deployFromHash(lender, WASM.backstop, salts.backstop, {
      backstop_token: comet, emitter, blnd_token: blnd, usdc_token: usdc,
      pool_factory: poolFactory, drop_list: [],
    }),
    deployFromHash(borrower, WASM.poolFactory, salts.poolFactory, {
      pool_init_meta: { backstop, blnd_id: blnd, pool_hash: Buffer.from(WASM.pool, "hex") },
    }),
    invoke(issuer, emitter, "initialize", {
      blnd_token: blnd, backstop, backstop_token: comet,
    }),
  ]);
  if (publishedBackstop !== backstop || publishedFactory !== poolFactory) {
    throw new Error("endereço publicado difere do calculado");
  }

  d.contracts = { BLND: blnd, USDC: usdc, RWA: rwa, oracle, cometFactory, comet, emitter, poolFactory, backstop };
  d.wasm = WASM;
  writeDeployment(d);
  console.log("instalação completa:", d.contracts);
}

if (import.meta.main) await main();
