// Saves the real testnet state of Circle's bridge contracts to .local/circle-fork.json,
// so `cargo test -- --ignored` can run the treasury against Circle's actual code.
// It copies exactly the ledger entries that a recent real transfer to Base touched.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Networks, hash, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

const MESSENGER = "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP";
const BASE = 6;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const toJson = (value: unknown) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? String(v) : v));

const latest = await server.getLatestLedger();
let id: string | undefined;
for (let back = 5_000; !id && back < 115_000; back += 10_000) {
  const { events } = await server.getEvents({
    startLedger: latest.sequence - back,
    filters: [{ type: "contract", contractIds: [MESSENGER] }],
    limit: 1_000,
  });
  id = events.findLast((e) => scValToNative(e.value)?.destination_domain === BASE)?.txHash;
}
if (!id) throw new Error("no recent Circle transfer from Stellar to Base on testnet");
const tx = await server.getTransaction(id);
if (tx.status !== "SUCCESS") throw new Error(`transaction ${id} is ${tx.status}`);

const { read_only, read_write } = JSON.parse(toJson(tx.envelopeXdr)).tx.tx.ext.v1.resources.footprint;
const keys = [...read_only, ...read_write].map((key) => xdr.LedgerKey.fromJson(key));
const { entries } = await server.getLedgerEntries(...keys);
const snapshot = {
  protocol_version: 30,
  sequence_number: latest.sequence,
  timestamp: Math.floor(Date.now() / 1000),
  network_id: Buffer.from(hash(new TextEncoder().encode(Networks.TESTNET))).toString("hex"),
  base_reserve: 5_000_000,
  min_persistent_entry_ttl: 2_073_600,
  min_temp_entry_ttl: 17_280,
  max_entry_ttl: 3_110_400,
  ledger_entries: entries.map((e) => ({
    entry: { last_modified_ledger_seq: e.lastModifiedLedgerSeq, data: e.val, ext: "v0" },
    live_until: e.liveUntilLedgerSeq ?? null,
  })),
};
const out = resolve(import.meta.dirname, "../.local/circle-fork.json");
mkdirSync(resolve(out, ".."), { recursive: true });
writeFileSync(out, toJson(snapshot));
console.log(`saved ${entries.length} of ${keys.length} entries used by testnet transfer ${id} to ${out}`);
