// Registra o hash de um relatório no contrato de `registry/`, publicando o contrato se preciso.
// Uso: npm run register -- ../relatorio.json
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { hash } from "@stellar/stellar-sdk";
import {
  deployFromHash, invoke, loadAccounts, read, readDeployment, uploadWasm, writeDeployment,
} from "./chain.ts";

const WASM = new URL("../../registry/target/wasm32v1-none/release/simulado_registry.wasm", import.meta.url);

const file = process.argv[2];
if (!file) {
  console.error("uso: npm run register -- <relatório.json>");
  process.exit(2);
}
const bytes = readFileSync(file);
const report = JSON.parse(bytes.toString("utf8")) as {
  schema: number; engine: string; configSha256: string;
  subject: { pool: string }; test: { collateralAsset: string };
};
if (report.schema !== 1) throw new Error(`formato de relatório ${report.schema} desconhecido`);

const { admin } = await loadAccounts();
const d = readDeployment();
if (!d.contracts.registry) {
  if (!existsSync(WASM)) throw new Error("rode `stellar contract build` em registry/ antes");
  d.wasm.registry = await uploadWasm(admin, readFileSync(WASM));
  d.contracts.registry = await deployFromHash(admin, d.wasm.registry, randomBytes(32), null);
  d.registryAuthor = admin.publicKey();
  writeDeployment(d);
  console.log("contrato de registro publicado:", d.contracts.registry);
}

const author = admin.publicKey();
const report_hash = Buffer.from(hash(bytes));
const { registry } = d.contracts;
const existing = await read(admin, registry, "get", { author, report_hash });
if (existing) {
  console.log("este relatório já estava registrado");
} else {
  const sent = await invoke(admin, registry, "publish", {
    author, report_hash,
    report: {
      pool: report.subject.pool, asset: report.test.collateralAsset,
      config_hash: Buffer.from(report.configSha256, "hex"), engine: report.engine,
    },
  });
  console.log("registrado na transação", sent.hash);
}
console.log({ contrato: registry, autor: author, hash: report_hash.toString("hex") });
