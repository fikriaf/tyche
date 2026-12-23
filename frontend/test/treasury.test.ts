import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { describe, keyFromSeed, keyHash, readCall, toHex, toUnits } from "../../backend/src/treasury.ts";

// treasury.ts opens the owner key it finds in the browser as it loads.
const seed = "5a".repeat(32);
Object.assign(globalThis, { localStorage: { getItem: (key: string) => (key === "owner-seed" ? seed : null) } });
const { ASKED, exact, plain, recordSpent, spent, withdrawal } = await import("../src/treasury.ts");
const { blockedBy } = await import("../src/news.ts");
type Live = Parameters<typeof recordSpent>[0];

const USDC = 10_000_000;
const left = (exposure: number, remote: number | null, onTheWay = 0) =>
  Number(spent({
    status: { usage: { exposure: String(exposure * USDC), sent_today: "0", returned: "0" } },
    remote: remote === null ? null : String(remote * USDC),
    onTheWay: String(onTheWay * USDC),
  } as unknown as Live)) / USDC;

test("money counts as spent only when it is neither on Base nor on its way", () => {
  assert.equal(left(100, 60), 40);
  assert.equal(left(200, 60, 100), 40);
  assert.equal(left(100, 0, 100), 0);
  assert.equal(left(100, 100), 0);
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

test("every amount the page fills in can be sent, down to the last digit", () => {
  for (const amount of [1n, 1_234_567_891n, 12_345_671_234_567n]) assert.equal(toUnits(plain(amount)), amount);
  assert.equal(exact(12_345_671_234_567n), "1,234,567.1234567 USDC");
});

test("a withdrawal can't go to the treasury itself, the USDC contract or a broken address", () => {
  const usdc = StrKey.encodeContract(new Uint8Array(32).fill(2));
  const state = { ...live(0), status: { ...live(0).status, usdc } } as Live;
  assert.throws(() => withdrawal(state, treasury, 1n), /own address/);
  assert.throws(() => withdrawal(state, usdc, 1n), /lost/);
  assert.throws(() => withdrawal(state, treasury.slice(0, -1), 1n), /not a Stellar address/);
});

test("withdrawing the full balance asks for everything, not for an amount that a refill can change", async () => {
  const asks = live(0, "ab".repeat(32)), usdc = StrKey.encodeContract(new Uint8Array(32).fill(2));
  const state = { ...asks, status: { ...asks.status, usdc }, balance: "500" } as Live;
  const to = StrKey.encodeContract(new Uint8Array(32).fill(3));
  const asked = async (amount: bigint) => {
    const got = server([200, {}]);
    await withdrawal(state, to, amount)();
    return got[0][1];
  };
  assert.match(await asked(500n), /^Send all the USDC in the treasury/);
  assert.match(await asked(499n), /^Send 0\.0000499 USDC/);
});

test("an agent that can't send is not shown as working", () => {
  const says = (thought: string) => blockedBy({ thought, approved: true, status: { frozen: false } } as Live);
  assert.ok(says("The treasury does not accept this server's agent key. The owner can give it a new one"));
  assert.ok(says("The bridge fee 1.20 USDC is over the limit"));
  assert.equal(says("Base holds 65.00 USDC, above the 50.00 USDC floor"), undefined);
});
