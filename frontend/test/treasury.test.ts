import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { describe, keyFromSeed, keyHash, readCall, toHex } from "../../backend/src/treasury.ts";

// treasury.ts opens the owner key it finds in the browser as it loads.
const seed = "5a".repeat(32);
Object.assign(globalThis, { localStorage: { getItem: (key: string) => (key === "owner-seed" ? seed : null) } });
const { ASKED, recordSpent, spent } = await import("../src/treasury.ts");
type Live = Parameters<typeof recordSpent>[0];

const USDC = 10_000_000;
const refill = (amount: number, status: string) => ({ hash: "", amount: String(amount * USDC), why: "", by: "rule", at: 0, status });
const left = (exposure: number, remote: number | null, ...transfers: ReturnType<typeof refill>[]) =>
  Number(spent({
    status: { usage: { exposure: String(exposure * USDC), sent_today: "0", returned: "0" } },
    remote: remote === null ? null : String(remote * USDC),
    transfers,
  } as unknown as Live)) / USDC;

test("money counts as spent only when it is neither on Base nor on its way", () => {
  assert.equal(left(100, 60, refill(100, "arrived")), 40);
  assert.equal(left(200, 60, refill(100, "burned"), refill(100, "arrived")), 40);
  assert.equal(left(100, 0, refill(100, "burned")), 0);
  assert.equal(left(100, 0, refill(100, "sending")), 0);
  assert.equal(left(100, 0, refill(100, "undelivered")), 0);
  assert.equal(left(100, 100, refill(50, "failed"), refill(100, "arrived")), 0);
});
test("an unknown or larger Base balance never counts as spent", () => {
  assert.equal(left(100, null), 0);
  assert.equal(left(100, 500), 0);
});

const treasury = StrKey.encodeContract(new Uint8Array(32).fill(1));
const live = (returned: number, owner = toHex(keyHash(keyFromSeed(Buffer.from(seed, "hex")).publicKey))) =>
  ({ treasury, passphrase: "test", ledger: 100, status: { owner, usage: { returned: String(returned * USDC) } } }) as unknown as Live;
/** Answers like the server and keeps what it was asked, as [path, what the call does]. */
function server(...answers: [status: number, body: unknown][]) {
  const got: [path: string, call: string][] = [];
  globalThis.fetch = (async (path: string, { body }: { body: string }) => {
    got.push([path, describe(readCall(JSON.parse(body).call))]);
    const [status, answer] = answers.shift()!;
    return new Response(JSON.stringify(answer), { status });
  }) as typeof fetch;
  return got;
}

test("trying again after an unclear answer does not record the spending twice", async () => {
  const got = server([500, { error: "timed out" }], [422, { error: "InvalidAmount" }], [200, {}]);
  await assert.rejects(recordSpent(live(100), 40n * 10_000_000n), /Not confirmed/);
  // It did land, and the page has seen the new total by now.
  await assert.rejects(recordSpent(live(140), 40n * 10_000_000n), /already saved/);
  assert.match(got[0][1], /^Save 140 USDC/);
  assert.match(got[1][1], /^Save 140 USDC/);
  // That is settled, so the same amount counts as new spending from now on.
  await recordSpent(live(140), 40n * 10_000_000n);
  assert.match(got[2][1], /^Save 180 USDC/);
});

test("without the owner key here, the signer app is asked and nothing is signed", async () => {
  const got = server([200, {}]);
  assert.equal(await recordSpent(live(0, "ab".repeat(32)), 40n * 10_000_000n), ASKED);
  assert.deepEqual(got.map(([path]) => path), ["/api/request"]);
});
