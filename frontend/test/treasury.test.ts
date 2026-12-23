import assert from "node:assert/strict";
import { test } from "node:test";

// treasury.ts looks for the owner key in the browser as it loads.
Object.assign(globalThis, { localStorage: { getItem: () => null } });
const { spent } = await import("../src/treasury.ts");

const USDC = 10_000_000;
const refill = (amount: number, status: string) => ({ hash: "", amount: String(amount * USDC), why: "", by: "rule", at: 0, status });
const left = (exposure: number, remote: number | null, ...transfers: ReturnType<typeof refill>[]) =>
  Number(spent({
    status: { usage: { exposure: String(exposure * USDC), sent_today: "0", returned: "0" } },
    remote: remote === null ? null : String(remote * USDC),
    transfers,
  } as unknown as Parameters<typeof spent>[0])) / USDC;

test("money counts as spent only when it is neither on Base nor on its way", () => {
  assert.equal(left(100, 60, refill(100, "arrived")), 40);
  assert.equal(left(200, 60, refill(100, "burned"), refill(100, "arrived")), 40);
  assert.equal(left(100, 0, refill(100, "burned")), 0);
  assert.equal(left(100, 0, refill(100, "sending")), 0);
  assert.equal(left(100, 100, refill(50, "failed"), refill(100, "arrived")), 0);
});
test("an unknown or larger Base balance never counts as spent", () => {
  assert.equal(left(100, null), 0);
  assert.equal(left(100, 500), 0);
});
