// Uso: npm run read -- <pool> [--network testnet|mainnet] [--candidate CODE:ISSUER --price 1.00] > pool.json
import { parseArgs } from "node:util";
import { StrKey } from "@stellar/stellar-sdk";
import { CandidateError, withCandidate } from "./candidate.ts";
import { connectWorking, isNetwork } from "./network.ts";
import { readPool } from "./pool.ts";

const { values: { network, candidate, price }, positionals: [pool] } = parseArgs({
  allowPositionals: true,
  options: {
    network: { type: "string", default: "testnet" }, candidate: { type: "string" }, price: { type: "string" },
  },
});
if (!pool || !StrKey.isValidContract(pool) || !isNetwork(network) || !candidate !== !price) {
  console.error("usage: npm run read -- POOL_ADDRESS [--network testnet|mainnet] [--candidate CODE:ISSUER --price DOLLARS]");
  process.exit(2);
}
try {
  const net = await connectWorking(network);
  const config = await readPool(net, pool);
  console.log(candidate && price ? await withCandidate(net, config, { token: candidate, price }) : config);
} catch (e) {
  if (!(e instanceof CandidateError)) throw e;
  console.error(`error: ${e.message}`);
  process.exit(1);
}
