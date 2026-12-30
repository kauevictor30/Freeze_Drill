// Consulta o contrato de `registry/`.
import { type Net, address, call } from "./network.ts";
import { xdr } from "@stellar/stellar-sdk";

export interface ReportRecord { ledger: number; timestamp: number }

export async function findRecord(
  net: Net, registry: string, author: string, reportHash: string,
): Promise<ReportRecord | null> {
  const found = await call<{ ledger: number; timestamp: bigint } | null>(
    net, registry, "get", address(author), xdr.ScVal.scvBytes(Buffer.from(reportHash, "hex")),
  );
  return found ? { ledger: found.ledger, timestamp: Number(found.timestamp) } : null;
}
