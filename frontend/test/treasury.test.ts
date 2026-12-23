import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { describe, keyFromSeed, keyHash, readCall, toHex, toUnits } from "../../backend/src/treasury.ts";

// treasury.ts opens the owner key it finds in the browser as it loads.
const seed = "5a".repeat(32);
const heard: Record<string, () => void> = {};
Object.assign(globalThis, { addEventListener: (name: string, then: () => void) => void (heard[name] = then), localStorage: { getItem: (key: string) => (key === "owner-seed" ? seed : null) } });
const { ASKED, exact, onItsWay, plain, isMeant, recordSpent, setFrozen, shouldPromptSpent, spent, withdrawal } = await import("../src/treasury.ts");
const { agentNews, answer, blockedBy, trail, walletNews } = await import("../src/news.ts");
const { nextAlertState } = await import("../src/alerts.ts");
type Live = Parameters<typeof recordSpent>[0];

const USDC = 10_000_000;
const refill = (amount: number, status: string) => ({ hash: "", amount: String(amount * USDC), why: "", by: "rule", at: 0, status, domain: 6 });
const pendingSum = (transfers: ReturnType<typeof refill>[]) =>
  String(transfers.filter((t) => ["burned", "sending", "undelivered"].includes(t.status)).reduce((sum, t) => sum + Number(t.amount), 0));
const left = (exposure: number, remote: number | null, ...transfers: ReturnType<typeof refill>[]) =>
  Number(spent({
    status: { usage: { exposure: String(exposure * USDC), sent_today: "0", returned: "0" } },
    wallets: [{ domain: 6, name: "Base", balance: remote === null ? null : String(remote * USDC), onTheWay: pendingSum(transfers), approved: true }],
    transfers,
  } as unknown as Live)) / USDC;

test("money counts as spent only when it is neither in a wallet nor on its way", () => {
  assert.equal(left(100, 60, refill(100, "arrived")), 40);
  assert.equal(left(200, 60, refill(100, "burned"), refill(100, "arrived")), 40);
  assert.equal(left(100, 0, refill(100, "burned")), 0);
  assert.equal(left(100, 0, refill(100, "sending")), 0);
  assert.equal(left(100, 0, refill(100, "undelivered")), 0);
  assert.equal(left(100, 100, refill(50, "failed"), refill(100, "arrived")), 0);
});
test("an old refill that never arrived is still on its way after 20 newer ones", () => {
  // The server sends the last 20 and older ones that are still open.
  const newer = Array.from({ length: 20 }, () => refill(2, "arrived"));
  for (const status of ["undelivered", "burned", "sending"]) {
    assert.equal(Number(onItsWay({ transfers: [...newer, refill(25, status)] as any })) / USDC, 25);
    assert.equal(left(65, 40, ...newer, refill(25, status)), 0);
  }
  for (const status of ["arrived", "failed"]) assert.equal(left(65, 40, ...newer, refill(25, status)), 25);
});
test("money on its way to a wallet that was replaced is not spent", () => {
  // The new wallet has nothing on its way. The open transfer to the old one stays in the list.
  const state = {
    status: { usage: { exposure: String(25 * USDC) } }, transfers: [refill(25, "burned")],
    wallets: [{ domain: 6, name: "Base", balance: "0", onTheWay: "0" }],
  } as unknown as Live;
  assert.equal(spent(state), 0n);
  assert.equal(onItsWay(state), BigInt(25 * USDC), "and it is not counted twice");
  assert.equal(onItsWay({ ...state, wallets: [{ ...state.wallets[0], onTheWay: String(25 * USDC) }] }), BigInt(25 * USDC));
});
test("missing pending aggregate or wallet balance suppresses spending prompts and alerts across polling gaps", () => {
  const wallet = {
    domain: 6,
    name: "Base",
    floor: String(50 * USDC),
    target: String(100 * USDC),
    balance: String(40 * USDC),
    onTheWay: String(25 * USDC),
    approved: true,
    thought: "Base holds 65.00 USDC, above the 50.00 USDC floor",
  };
  const state = {
    balance: String(500 * USDC),
    thought: wallet.thought,
    status: {
      frozen: false,
      policy: { per_transfer: String(100 * USDC), per_day: String(250 * USDC), max_exposure: String(400 * USDC), max_fee: String(USDC) },
      usage: { exposure: String(65 * USDC), sent_today: "0", returned: "0" },
    },
    wallets: [wallet],
    transfers: Array.from({ length: 20 }, (_, i) => ({ ...refill(2, "arrived"), hash: `h${i}` })),
  } as unknown as Live;
  assert.equal(onItsWay(state), BigInt(25 * USDC));
  assert.equal(spent(state), 0n);
  assert.equal(shouldPromptSpent(state, spent(state), false), false);
  assert.match(answer("How much money do I have?", state, 0n)!, /25\.00 USDC is on its way/);

  const firstAlert = nextAlertState(undefined, state, 0n);
  const withoutAggregate = { ...state, wallets: [{ ...wallet, onTheWay: undefined }] } as unknown as Live;
  const withoutRemote = { ...state, wallets: [{ ...wallet, balance: null }] } as unknown as Live;
  assert.equal(spent(withoutAggregate), 0n);
  assert.equal(spent(withoutRemote), 0n);
  assert.equal(shouldPromptSpent(withoutAggregate, BigInt(25 * USDC), true), false);
  assert.equal(shouldPromptSpent(withoutRemote, BigInt(25 * USDC), true), false);
  const gapRemote = nextAlertState(firstAlert.next, withoutRemote, 0n);
  assert.deepEqual(gapRemote.notes, []);
  assert.deepEqual(nextAlertState(gapRemote.next, state, 0n).notes, []);
  const gapAggregate = nextAlertState(firstAlert.next, withoutAggregate, 0n);
  assert.deepEqual(gapAggregate.notes, []);
  assert.deepEqual(nextAlertState(gapAggregate.next, state, 0n).notes, []);
});
test("an unknown or larger Base balance never counts as spent", () => {
  assert.equal(left(100, null), 0);
  assert.equal(left(100, 500), 0);
});
test("what is spent counts all wallets, and nothing while one of them can't be read", () => {
  const all = (...balances: (number | null)[]) => Number(spent({
    status: { usage: { exposure: String(200 * USDC) } }, transfers: [],
    wallets: balances.map((balance) => ({ balance: balance === null ? null : String(balance * USDC), onTheWay: "0" })),
  } as unknown as Live)) / USDC;
  assert.equal(all(60, 100), 40);
  assert.equal(all(60, null), 0);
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

test("a click that lands as the window comes to the front signs nothing, except to freeze", async () => {
  const got = server([200, {}], [200, {}]);
  heard.focus();
  await assert.rejects(recordSpent(live(100), BigInt(5 * USDC)), /Nothing was signed/);
  assert.equal(got.length, 0);
  await setFrozen(live(100), true);
  assert.equal(got.length, 1, "an alarm never waits");
  assert.ok(isMeant(Date.now() + 1_000));
  await new Promise((done) => setTimeout(done, 750));
  await recordSpent(live(100), BigInt(5 * USDC));
  assert.equal(got.length, 2);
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

const agent = (thought: string, ...wallets: { approved: boolean; thought: string }[]) =>
  ({ thought, wallets, status: { frozen: false } }) as unknown as Live;
test("an agent that can't send is not shown as working", () => {
  const says = (thought: string) => blockedBy(agent(thought, { approved: true, thought }));
  assert.ok(says("The treasury does not accept this server's agent key. The owner can give it a new one"));
  assert.ok(says("The bridge fee 1.20 USDC is over the limit"));
  assert.equal(says("Base holds 65.00 USDC, above the 50.00 USDC floor"), undefined);
  assert.equal(says("Ethereum needs money but its share of today's limit leaves only 0.40 USDC"), "today's limit");
  // A wallet the owner did not approve, or one with a high fee, does not stop the others.
  const fine = { approved: true, thought: "Base has 65.00 USDC, above the 50.00 USDC floor" };
  assert.equal(blockedBy(agent("", { approved: false, thought: "Arc needs money but today's limit leaves only 0 USDC" }, fine)), undefined);
  assert.equal(blockedBy(agent("", { approved: true, thought: "The bridge fee 1.20 USDC is over the limit" }, fine)), undefined);
});
test("a fee that Circle does not tell is not a balance that can't be read, and not a limit", () => {
  const thought = "Can't get the bridge fee for Base: iris-api-sandbox.circle.com did not answer: ERR_TLS_CERT_ALTNAME_INVALID";
  const wallet = { domain: 6, name: "Base", approved: true, balance: "0", onTheWay: "0", floor: "500000000", thought };
  const state = { ...agent(`Could not act: ${thought}`, wallet), balance: "10000000000", transfers: [] } as unknown as Live;
  assert.equal(walletNews(state.wallets[0]), "Bridge fee unavailable, trying again");
  assert.match(agentNews(state).says, /^Circle's bridge fee for Base is unavailable\. Nothing is sent/);
  assert.equal(blockedBy(state), undefined);
  const full = "Base needs money but the exposure limit leaves only 0 USDC";
  const stopped = { ...agent(full, { ...wallet, thought: full }), balance: "10000000000", transfers: [] } as unknown as Live;
  assert.equal(agentNews(stopped).says, "Your Base wallet is low. Refills are stopped by the limit for money outside at once.");
});

test("the last refill is followed only as far as the networks have shown it", () => {
  const steps = (status: string) => trail({ status, domain: 6 } as any).map(({ words, is }) => `${is}: ${words}`);
  assert.deepEqual(steps("sending"), ["done: Signed by the agent", "now: Leaving Stellar", "next: Arrives on Base"]);
  assert.deepEqual(steps("burned"), ["done: Signed by the agent", "done: Left Stellar", "now: On its way to Base"]);
  assert.deepEqual(steps("arrived"), ["done: Signed by the agent", "done: Left Stellar", "done: Arrived on Base"]);
  assert.deepEqual(steps("undelivered"), ["done: Signed by the agent", "done: Left Stellar", "bad: Circle did not deliver it to Base"]);
  assert.deepEqual(steps("failed"), ["done: Signed by the agent", "bad: Failed, nothing moved"]);
});
