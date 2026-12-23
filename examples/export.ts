// Saves the treasury's payments as a table for your bookkeeping. Needs your password, and no key.
//   TYCHE_NAME=... TYCHE_PASSWORD=... node examples/export.ts payments.csv
import { writeFileSync } from "node:fs";
import { withPassword } from "./session.ts";

const url = process.env.TYCHE_URL ?? "http://127.0.0.1:4000";
const file = process.argv[2] ?? "payments.csv";

type Payment = { hash: string; at: number; amount: string; out: boolean; other: string | null; refill: boolean };
const answer = await fetch(`${url}/api/money`, { headers: await withPassword(url) });
const money: { list: Payment[]; error?: string } = await answer.json();
if (!answer.ok) throw new Error(money.error);

/** Moves the decimal point without rounding: "705000000" becomes "70.5000000". */
const usdc = (units: string) => units.padStart(8, "0").replace(/(\d{7})$/, ".$1");

const rows = money.list.map(({ hash, at, amount, out, other, refill }) => [
  new Date(at).toISOString(),
  refill ? "refill" : out ? "withdrawal" : "deposit",
  (out ? "-" : "") + usdc(amount),
  other ?? "",
  hash,
]);
const table = [["time", "kind", "usdc", "address", "transaction"], ...rows];
writeFileSync(file, table.map((row) => row.join(",")).join("\n") + "\n");
console.log(`${rows.length} payments saved to ${file}`);
