import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Address, StrKey, buildAuthorizationEntryPreimage, hash, scValToNative, xdr } from "@stellar/stellar-sdk";
import { advise, decide, historySummary, fate, whose, type Decision, type View } from "../src/agent.ts";
import { chainOf } from "../src/chains.ts";
import { config } from "../src/config.ts";
import { circleRemote, feeFromQuote } from "../src/remote.ts";
import {
  USDC, calls, describe, evmToBytes32, keyFromSeed, keyHash, ownerSigned, readCall, signCall, signFreeze, signTransfer, terms,
} from "../src/treasury.ts";

const base = chainOf(6);
const usdc = (n: number) => BigInt(Math.round(n * 1e6)) * 10n;
const view = (over: Partial<View> = {}): View => ({
  name: "Base", floor: usdc(50), target: usdc(100), remote: usdc(20), inFlight: 0n, treasury: usdc(1000), fee: usdc(0.02),
  policy: { per_transfer: usdc(100), per_day: usdc(250), max_exposure: usdc(400), max_fee: usdc(1) },
  usage: { sent_today: 0n, exposure: 0n }, frozen: false, approved: true, ...over,
});
const amount = (v: View) => {
  const d = decide(v);
  assert.ok(d.send, d.why);
  return d.amount;
};

test("tops up to the target and covers the fee", () => {
  assert.equal(amount(view()), usdc(80.02));
});

test("does nothing at or above the floor, counting money in flight", () => {
  assert.equal(decide(view({ remote: usdc(50) })).send, false);
  assert.equal(decide(view({ remote: usdc(20), inFlight: usdc(80) })).send, false);
});

test("never asks for more than any limit allows", () => {
  const policy = view().policy;
  assert.equal(amount(view({ policy: { ...policy, per_transfer: usdc(30) } })), usdc(30));
  assert.equal(amount(view({ usage: { sent_today: usdc(240), exposure: 0n } })), usdc(10));
  assert.equal(amount(view({ usage: { sent_today: 0n, exposure: usdc(395) } })), usdc(5));
  assert.equal(amount(view({ treasury: usdc(7) + 3n })), usdc(7));
});

test("stops when blocked and says so", () => {
  const cases: Partial<View>[] = [
    { frozen: true }, { approved: false }, { fee: usdc(2) },
    { usage: { sent_today: usdc(250), exposure: 0n } },
    { usage: { sent_today: 0n, exposure: usdc(400) } },
    // The owner lowered the limit below what is already out.
    { usage: { sent_today: 0n, exposure: usdc(500) } },
  ];
  for (const over of cases) {
    const d = decide(view(over));
    assert.ok(!d.send && !/above the .* floor/.test(d.why), d.why);
  }
});

/** A stand-in for OpenRouter that answers with the given tool calls, one per request. */
async function model(...steps: { name: string; args: unknown }[]) {
  const seen: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push(JSON.parse(body));
    const step = steps[Math.min(seen.length, steps.length) - 1];
    res.writeHead(step ? 200 : 500, { "content-type": "application/json" });
    const call = step && { id: `call_${seen.length}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } };
    res.end(JSON.stringify({
      id: `reply_${seen.length}`, object: "chat.completion", created: 0, model: "test",
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [call] } }],
    }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  after(() => server.close());
  return { seen, ai: { ...config.ai, key: "test", model: "test", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } };
}
const propose = (amount: unknown, why: unknown = "enough for today") => ({ name: "propose_transfer", args: { amount, why } });
const history = [{ amount: usdc(80), at: Date.UTC(2026, 11, 22), status: "arrived" }];
const outcome = ({ amount, why, by }: { amount: bigint; why: string; by: string }) => ({ amount, why, by });

test("the weekly context is computed from the server's history and a fixed clock", () => {
  const now = Date.UTC(2026, 11, 24, 12, 0);
  const day = 86_400_000;
  const past = [
    { amount: usdc(10), at: now - day, status: "arrived" },
    { amount: usdc(20), at: now - 3 * day, status: "burned" },
    { amount: usdc(30), at: now - 8 * day, status: "arrived" },
    { amount: usdc(40), at: now - 20 * day, status: "burned" },
    { amount: usdc(50), at: now - 2 * day, status: "failed" },
    { amount: usdc(60), at: now - 4 * day, status: "undelivered" },
    { amount: usdc(70), at: now - 5 * day, status: "sending" },
    { amount: usdc(80), at: now + day, status: "arrived" },
  ];
  assert.deepEqual(historySummary(past, now), {
    now: new Date(now).toISOString(),
    history_days: 20,
    spent_last_7d: 10,
    spent_last_30d: 40,
    last_transfer_at: new Date(now - day).toISOString(),
    transfer_count: 7,
  });
  assert.deepEqual(historySummary([], now), {
    now: new Date(now).toISOString(),
    history_days: 0,
    spent_last_7d: 0,
    spent_last_30d: 0,
    last_transfer_at: null,
    transfer_count: 0,
  });
});

test("the model sees the weekly context and is told to read the treasury first", async () => {
  const v = view();
  const rule = decide(v);
  assert.ok(rule.send);
  const now = Date.UTC(2026, 11, 24, 12, 0);
  const { seen, ai } = await model({ name: "read_treasury", args: {} }, propose(45));
  await advise(v, rule, history, ai, false, now);
  const toolResults = seen[1].messages.filter((m: { role: string }) => m.role === "tool").map((m: { content: string }) => m.content);
  const figures = JSON.parse(toolResults.at(-1));
  assert.equal(figures.now, new Date(now).toISOString());
  assert.equal(figures.history_days, 2.5);
  assert.equal(figures.spent_last_7d, 80);
  assert.equal(figures.spent_last_30d, 80);
  assert.equal(figures.last_transfer_at, new Date(Date.UTC(2026, 11, 22)).toISOString());
  assert.equal(figures.transfer_count, 1);
  const system = JSON.stringify(seen[0].messages.find((m: { role: string }) => m.role === "system")?.content ?? "");
  assert.match(system, /read_treasury/);
  assert.match(system, /before proposing/i);
});

test("the deep agent reads the figures, then picks an amount inside the range", async () => {
  const v = view();
  const rule = decide(v);
  assert.ok(rule.send);
  const { seen, ai } = await model({ name: "read_treasury", args: {} }, { name: "read_past_transfers", args: {} }, propose(45));
  const got = await advise(v, rule, history, ai);
  assert.deepEqual(outcome(got), { amount: usdc(45), why: "enough for today", by: "ai" });
  assert.equal(got.fallbackReason, undefined);
  assert.deepEqual([got.modelCalls, got.toolCalls], [seen.length, seen.length]);
  const told = JSON.stringify(seen.at(-1).messages);
  assert.match(told, /most_you_may_send/);
  assert.match(told, /2026-12-22/);
});

test("the deep agent may correct an amount outside the range, but never sends one", async () => {
  const v = view();
  const rule = decide(v);
  assert.ok(rule.send);
  const corrected = await model(propose(5000), propose(45));
  assert.equal((await advise(v, rule, history, corrected.ai)).amount, usdc(45));
  assert.match(JSON.stringify(corrected.seen[1].messages), /Refused/);
  for (const bad of [propose(5000), propose(-5), propose(1), propose("lots"), propose(null), { name: "write_todos", args: { todos: [] } }]) {
    const { seen, ai } = await model(bad);
    const got = await advise(v, rule, history, ai);
    assert.deepEqual(outcome(got), { amount: rule.amount, why: rule.why, by: "rule" }, JSON.stringify(bad));
    assert.ok(got.fallbackReason, JSON.stringify(bad));
    assert.ok(seen.length <= 12, `${seen.length} model calls`);
  }
});

test("without a working model the rule decides", async () => {
  const v = view();
  const rule = decide(v);
  assert.ok(rule.send);
  const down = await model();
  const noKey = await advise(v, rule, history, { ...config.ai, key: undefined });
  assert.deepEqual(outcome(noKey), { amount: rule.amount, why: rule.why, by: "rule" });
  assert.equal(noKey.fallbackReason, "no_key");
  const unavailable = await advise(v, rule, history, down.ai);
  assert.equal(unavailable.by, "rule");
  assert.equal(unavailable.fallbackReason, "provider_error");
});

test("a single allowed amount skips the model", async () => {
  const v = view();
  const rule = { ...(decide(v) as Extract<Decision, { send: true }>), min: usdc(80.02), amount: usdc(80.02) };
  const { seen, ai } = await model(propose(45));
  const got = await advise(v, rule, history, ai);
  assert.equal(got.by, "rule");
  assert.equal(got.fallbackReason, "degenerate_range");
  assert.equal(seen.length, 0);
});

test("the smallest amount the model is told is one it may send", async () => {
  const v = view();
  const rule = decide(v);
  assert.ok(rule.send);
  const { seen, ai } = await model({ name: "read_treasury", args: {} }, propose(45));
  await advise(v, rule, history, ai);
  const told = JSON.parse(seen[1].messages.at(-1).content);
  const answer = await model(propose(told.least_you_may_send));
  assert.equal((await advise(v, rule, history, answer.ai)).by, "ai");
});

test("reads Circle's fee quote", () => {
  const quotes = [
    { finalityThreshold: 1000, minimumFee: 1, forwardFee: { med: 1 } },
    { finalityThreshold: 2000, minimumFee: 1.5, forwardFee: { med: 200_000 } },
  ];
  // For 100 USDC to arrive, more than that leaves, and Circle takes its share of all of it.
  const fee = feeFromQuote(quotes, usdc(100));
  const left = (fee + usdc(100)) * 150n / 1_000_000n + usdc(0.2);
  assert.ok(fee >= left && fee < left + 20n, `${fee} for ${left}`);
  // Circle drops the seventh decimal.
  assert.equal(fee % 10n, 0n);
  assert.equal(feeFromQuote([{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { med: 200_000 } }], usdc(100)), usdc(0.2));
  const quote = { finalityThreshold: 2000, minimumFee: 1, forwardFee: { med: 1 } };
  for (const odd of [[], {}, null, "down", [null], ...[
    { forwardFee: null }, { forwardFee: { med: -1 } }, { forwardFee: { med: 1.5 } }, { forwardFee: { med: "" } },
    { minimumFee: null }, { minimumFee: -1 }, { minimumFee: 10_000 }, { minimumFee: undefined },
  ].map((x) => [{ ...quote, ...x }])]) assert.throws(() => feeFromQuote(odd, 1n), /no standard fee quote/, JSON.stringify(odd));
});

test("rejects malformed Base addresses", () => {
  assert.equal(evmToBytes32("0x" + "ab".repeat(20)).length, 32);
  for (const bad of ["", "0x12", "0x" + "zz".repeat(20), "ab".repeat(20)]) assert.throws(() => evmToBytes32(bad));
});

test("rejects a Base address with a typing mistake", () => {
  // The first example of EIP-55, then with one letter in the wrong case, then with two digits swapped.
  assert.equal(evmToBytes32("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed").length, 32);
  assert.throws(() => evmToBytes32("0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed"));
  assert.throws(() => evmToBytes32("0x5aAeb6035F3E94C9b9A09f33669435E7Ef1BeAed"));
});

test("testnet needs a real Base wallet", () => {
  const start = (wallet: string) => spawnSync(process.execPath, [fileURLToPath(new URL("../src/config.ts", import.meta.url))], {
    env: { ...process.env, STELLAR_NETWORK: "testnet", BASE_WALLET: wallet }, encoding: "utf8",
  });
  assert.match(start("").stderr, /BASE_WALLET/);
  assert.equal(start("0x" + "ab".repeat(20)).status, 0);
});

test("config refuses unsafe agent settings", () => {
  const start = (extra: Record<string, string>) => spawnSync(process.execPath, [fileURLToPath(new URL("../src/config.ts", import.meta.url))], {
    env: { ...process.env, STELLAR_NETWORK: "local", BASE_WALLET: "0x" + "ab".repeat(20), ...extra }, encoding: "utf8",
  });
  // Node would take the last one for no wait at all, and never stop asking.
  for (const bad of ["0", "-1", "NaN", "abc", "99", "3000000000"]) {
    const got = start({ AGENT_INTERVAL_MS: bad });
    assert.notEqual(got.status, 0, bad);
    assert.match(got.stderr, /AGENT_INTERVAL_MS/);
  }
  assert.match(start({ AGENT_FLOOR: "100", AGENT_TARGET: "100" }).stderr, /AGENT_TARGET/);
  for (const [name, value] of [["AI_TIMEOUT_MS", "0"], ["AI_MAX_CALLS", "0"], ["AI_MAX_TOKENS", "50"], ["AI_MAX_RETRIES", "-1"], ["AI_TIMEOUT_MS", "5000000000"], ["AI_MAX_CALLS", "2.5"]]) {
    const got = start({ [name]: value });
    assert.notEqual(got.status, 0, name);
    assert.match(got.stderr, new RegExp(name));
  }
  assert.equal(start({ AGENT_INTERVAL_MS: "100", AI_MAX_RETRIES: "0" }).status, 0);
  const empty = { AGENT_INTERVAL_MS: "", OPENROUTER_MODEL: "", AI_TIMEOUT_MS: "", AI_MAX_RETRIES: "", AI_MAX_CALLS: "", AI_MAX_TOKENS: "" };
  assert.equal(start(empty).stderr, "", "an empty line in .env means the default");
});

test("a transfer is only lost when it can never land", () => {
  const t = { sequence: 4, validUntil: 1_000 };
  assert.equal(fate(t, true, 5n, 990), "burned");
  assert.equal(fate(t, false, 4n, 990), "sending");
  assert.equal(fate(t, false, 4n, 1_000), "sending", "still valid");
  assert.equal(fate(t, false, 4n, 1_100), "failed");
  // It landed, but this RPC does not know the transaction or someone else sent it first.
  assert.equal(fate(t, false, 5n, 1_100), "burned");
});

test("a transfer is ours only if we wrote it down, word for word", () => {
  const ours = { terms: "4 6 aa 800000000 200000 low_balance", amount: "800000000" };
  const earlier = { terms: "4 6 aa 700000000 200000 low_balance", amount: "700000000" };
  const elsewhere = "4 6 bb 800000000 200000 low_balance";
  const one = (amount: bigint) => ({ transfers: 1, amount });
  // Also when someone else submitted it before us: what it says is still what we signed.
  assert.equal(whose([earlier, ours], one(800_000_000n), { terms: ours.terms }), "ours");
  assert.equal(whose([earlier, ours], one(700_000_000n), { terms: earlier.terms }), "ours");
  // A thief took the number we were about to use, for the same amount but another wallet.
  assert.equal(whose([ours], one(800_000_000n), { terms: elsewhere }), "theirs");
  // The treasury's own count and sum are enough for these, so an RPC cannot hide or delay them.
  assert.equal(whose([], one(800_000_000n)), "theirs", "we never signed that number");
  assert.equal(whose([ours], one(10_000_000n)), "theirs", "another amount");
  assert.equal(whose([ours], { transfers: 2, amount: 810_000_000n }), "theirs", "ours and one more");
  assert.equal(whose([ours], { transfers: 2, amount: 800_000_000n }), "theirs", "two that add up to ours");
  // No false alarm while the RPC is behind.
  assert.equal(whose([ours], one(800_000_000n)), "unknown");
});

test("when the history is gone for good, the treasury's own count and sum decide", () => {
  const ours = [{ terms: "4 6 aa 800000000 200000 low_balance", amount: "800000000" }];
  assert.equal(whose(ours, { transfers: 1, amount: 800_000_000n }, { forgotten: true }), "ours", "no false alarm");
  assert.equal(whose(ours, { transfers: 1, amount: 790_000_000n }, { forgotten: true }), "theirs", "not in silence");
  assert.equal(whose([], { transfers: 1, amount: 800_000_000n }, { forgotten: true }), "theirs");
});

test("ledgers the RPC no longer has are an answer, not an error", async () => {
  const treasury = StrKey.encodeContract(new Uint8Array(32).fill(9));
  const transfer = signTransfer(keyFromSeed(new Uint8Array(32).fill(7)), treasury, {
    amount: 10n * USDC, domain: 6, recipient: new Uint8Array(32).fill(1), maxFee: 1n, reason: "low_balance", sequence: 4n, ledger: 6_390_000,
  }).args[0];
  const said = scValToNative(transfer);
  const val = (x: xdr.ScVal) => x.toXdr("base64");
  const event = {
    type: "contract", ledger: 6_390_005, ledgerClosedAt: "", contractId: treasury, id: "1", operationIndex: 0, transactionIndex: 1,
    txHash: "cd".repeat(32), inSuccessfulContractCall: true, value: val(transfer),
    topic: [xdr.ScVal.scvSymbol("bridged"), xdr.ScVal.scvU32(6), xdr.ScVal.scvBytes(said.recipient)].map(val),
  };
  // What the testnet RPC answers: seven days of ledgers, an error outside them, and 10,000 ledgers per question.
  const [oldestLedger, latestLedger] = [6_275_840, 6_396_799];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const reply = (x: object) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...x }));
    if (method === "getHealth") return reply({ result: { status: "healthy", oldestLedger, latestLedger, ledgerRetentionWindow: 120_960 } });
    const from = params.startLedger;
    if (from < oldestLedger || from > latestLedger)
      return reply({ error: { code: -32600, message: `startLedger must be within the ledger range: ${oldestLedger} - ${latestLedger}` } });
    const events = event.ledger >= from && event.ledger < from + 10_000 ? [event] : [];
    reply({ result: { events, cursor: "", oldestLedger, latestLedger } });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  after(() => server.close());
  config.rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { bridged } = await import("../src/chain.ts");
  assert.deepEqual(await bridged(treasury, 3, 6_200_000), { forgotten: true });
  assert.deepEqual(await bridged(treasury, 5, 6_390_000), { forgotten: false }, "not there yet");
  const landed = { terms: terms(said), hash: event.txHash };
  assert.deepEqual(await bridged(treasury, 4, 6_389_990), landed);
  assert.deepEqual(await bridged(treasury, 4, 6_200_000), landed, "far from where the search starts");
});

test("two transfers with any difference do not say the same", () => {
  const treasury = StrKey.encodeContract(new Uint8Array(32).fill(9));
  const key = keyFromSeed(new Uint8Array(32).fill(7));
  const t = { amount: 10n * USDC, domain: 6, recipient: new Uint8Array(32).fill(1), maxFee: 1n, reason: "low_balance", sequence: 3n, ledger: 100 };
  const says = (over: Partial<typeof t> = {}) => terms(scValToNative(signTransfer(key, treasury, { ...t, ...over }).args[0]));
  assert.equal(says({ ledger: 200 }), says(), "signed again later, it is still the same transfer");
  const others = [{ amount: 11n * USDC }, { recipient: new Uint8Array(32).fill(2) }, { maxFee: 2n }, { reason: "other" }, { sequence: 4n }, { domain: 0 }];
  for (const over of others) assert.notEqual(says(over), says(), Object.keys(over)[0]);
});

test("money counts as arrived when Base itself says so", async () => {
  const nonce = "ab".repeat(32);
  const none = "00".repeat(32), other = "cd".repeat(32);
  const treasury = "7e".repeat(32), stranger = "66".repeat(32);
  // The parts of Circle's message that matter here: its nonce, where it goes and who burned it.
  const from = (sender: string, id: string) => `0x000000010000001b00000006${id}${"0".repeat(408)}${sender}${"0".repeat(200)}`;
  const sent = { message: from(treasury, none), forwardState: "PENDING", forwardTxHash: "0x01" as string | null };
  let minted = false, block = "0x10";
  const asked: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const reply = (x: unknown) => res.end(JSON.stringify(x));
    if (req.url!.includes("new")) return res.writeHead(404).end();
    // Anyone can pass on the agent's transfer from a contract that burns something of its own first.
    if (req.url!.includes("mixed")) return reply({ messages: [{ message: from(stranger, other), forwardState: "FAILED" }, sent] });
    if (req.url!.startsWith("/v2")) return reply({ messages: [sent] });
    const { method, params } = JSON.parse(body);
    asked.push(params);
    if (method === "eth_blockNumber") return reply({ result: block });
    // Circle's contract counts the empty nonce as used.
    const answer = params[0].data.endsWith(none) || params[0].data.endsWith(other) ? 1 : params[0].data.endsWith(nonce) ? Number(minted) : 5_000_000;
    reply({ result: "0x" + answer.toString(16).padStart(64, "0") });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  after(() => server.close());
  const id = StrKey.encodeContract(Buffer.from(treasury, "hex"));
  config.circle.iris = config.rpc[6] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const wallet = { chain: base, address: `0x${"11".repeat(20)}`, account: `0x${"11".repeat(20)}`, floor: 0n, target: 0n };
  const read = (...hashes: string[]) => circleRemote.read(base, wallet, hashes.map((hash) => ({ hash, recipient: none })), id);

  // Not attested yet, so the message has no nonce.
  assert.deepEqual((await read("a")).minted, []);
  sent.message = sent.message.replace(none, nonce);
  // Somebody else's burn in the same transaction says nothing about ours.
  assert.deepEqual(await read("mixed"), { balance: usdc(5), minted: [], undelivered: [] });
  // Circle already names a transaction, but Base does not show the money yet.
  assert.deepEqual(await read("a", "new"), { balance: usdc(5), minted: [], undelivered: [] });
  sent.forwardState = "FAILED";
  sent.forwardTxHash = null;
  assert.deepEqual(await read("a"), { balance: usdc(5), minted: [], undelivered: ["a"] });
  // Someone finished the delivery by hand.
  minted = true;
  assert.deepEqual(await read("a"), { balance: usdc(5), minted: ["a"], undelivered: [] });
  // Another of Base's servers, which has not seen that delivery yet.
  block = "0xf";
  await read("a");
  assert.ok(asked.filter((p) => p.length).every((p) => p[1] === "0x10"), "every answer is from one block, and never from an earlier one");
});

test("says who did not answer, and why", async () => {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  await new Promise((done) => server.close(done)); // now nothing listens there
  const before = config.circle.iris;
  config.circle.iris = `http://${host}`;
  after(() => { config.circle.iris = before; });
  const error = { message: `${host} did not answer: ECONNREFUSED` };
  await assert.rejects(circleRemote.fee(base, usdc(10)), error);
  await assert.rejects(circleRemote.read(base, undefined, [{ hash: "a", recipient: "" }], StrKey.encodeContract(new Uint8Array(32))), error);
});

test("says in plain words why Circle refused", async () => {
  const { explain } = await import("../src/chain.ts"); // late, because an earlier test sets the RPC it talks to
  const refused = (code: number) => {
    const body = new xdr.ContractEventV0({
      topics: [xdr.ScVal.scvSymbol("error"), xdr.ScVal.scvError(xdr.ScError.sceContract(code))],
      data: xdr.ScVal.scvVec([xdr.ScVal.scvString("failing with contract error"), xdr.ScVal.scvU32(code)]),
    });
    const event = new xdr.ContractEvent({
      ext: xdr.ExtensionPoint.v0(), contractId: null, type: xdr.ContractEventType.diagnostic, body: xdr.ContractEventBody.v0(body),
    });
    return explain({ error: "", events: [new xdr.DiagnosticEvent({ inSuccessfulContractCall: false, event })] });
  };
  assert.equal(refused(1000), "Circle has paused its bridge");
  assert.equal(refused(6100), "Circle has banned this treasury from its bridge");
  assert.equal(refused(4321), "failing with contract error");
});

test("relays only what the owner signed", async () => {
  const [owner, stranger] = [7, 8].map((n) => keyFromSeed(new Uint8Array(32).fill(n)));
  const [treasury, other] = [9, 10].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n)));
  const call = calls.setFrozen(treasury, true);
  const net = { passphrase: "test", ledger: 100 };
  const ok = (entry: xdr.SorobanAuthorizationEntry, over: { call?: typeof call; passphrase?: string } = {}) =>
    ownerSigned(entry, over.call ?? call, treasury, keyHash(owner.publicKey), over.passphrase ?? "test");
  const signed = await signCall(owner, treasury, call, net);
  assert.equal(ok(signed), true);
  assert.equal(ok(signed, { call: calls.setFrozen(treasury, false) }), false, "another call");
  assert.equal(ok(signed, { passphrase: "main" }), false, "another network");
  assert.equal(ok(await signCall(stranger, treasury, call, net)), false, "another key");
  assert.equal(ok(await signCall(owner, other, call, net)), false, "another treasury");
  // The owner's public key with someone else's signature.
  assert.equal(ok(await signCall({ publicKey: owner.publicKey, secretKey: stranger.secretKey }, treasury, call, net)), false);
  // No signature at all: the fee payer's own authority.
  const { rootInvocation } = signed;
  const credentials = xdr.SorobanCredentials.sorobanCredentialsSourceAccount();
  assert.equal(ok(new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation })), false, "unsigned");
});

test("tells the owner exactly what a signature does", () => {
  const treasury = StrKey.encodeContract(new Uint8Array(32).fill(9));
  const wallet = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
  assert.match(describe(calls.setDestination(treasury, 6, evmToBytes32(wallet), true)), new RegExp(`Let .*${wallet}`));
  assert.match(describe(calls.setDestination(treasury, 6, evmToBytes32(wallet), false)), new RegExp(`Stop .*${wallet}`));
  const limits = { per_transfer: usdc(100), per_day: usdc(250), max_exposure: usdc(400), max_fee: usdc(90) };
  assert.match(describe(calls.setPolicy(treasury, limits)), /100 USDC .*250 USDC .*400 USDC .*fee .*90 USDC/);
  assert.match(describe(calls.recordReturn(treasury, 1n)), /0\.0000001 USDC.*not lower/);
  const to = StrKey.encodeContract(new Uint8Array(32).fill(3));
  assert.match(describe(calls.withdraw(treasury, treasury, to, usdc(12.5))), new RegExp(`12\\.5 USDC .*${to}`));
  // It would move nothing, and the owner could think the money is safe now.
  assert.throws(() => describe(calls.withdraw(treasury, treasury, treasury, usdc(12.5))), /treasury itself/);
  assert.throws(() => describe(calls.withdrawAll(treasury, treasury)), /treasury itself/);
  assert.match(describe(calls.setAgent(treasury, new Uint8Array(32).fill(0xab))), /(ab){32}/);
  assert.match(describe(calls.setFrozen(treasury, false)), /^Unfreeze/);
  assert.throws(() => describe({ contract: treasury, fn: "upgrade", args: [] }));
  // On a chain that nobody here knows, nobody can say whose wallet it is.
  const elsewhere = calls.setDestination(treasury, 6, evmToBytes32(wallet), true);
  elsewhere.args[0] = xdr.ScVal.scvU32(27);
  assert.throws(() => describe(elsewhere));
  // The signer app has its own copy of these texts, tested against the same file.
  for (const [call, text] of JSON.parse(readFileSync(new URL("../../signer/src/calls.json", import.meta.url), "utf8")))
    assert.equal(describe(readCall(call)), text);
});

test("Node's own ML-DSA accepts the owner's and the agent's signatures", async () => {
  const key = keyFromSeed(new Uint8Array(32).fill(7));
  const treasury = StrKey.encodeContract(new Uint8Array(32).fill(9));
  const call = calls.setFrozen(treasury, true);
  const entry = await signCall(key, treasury, call, { passphrase: "test", ledger: 100 });
  const { public_key, signature } = scValToNative((entry.credentials as any).addressV2.signature);
  assert.deepEqual(new Uint8Array(public_key), key.publicKey);

  const payload = hash(buildAuthorizationEntryPreimage(entry, 160, "test").toXdr());
  const message = Buffer.concat([payload, new Address(treasury).toScVal().toXdr()]);
  const publicKey = createPublicKey({
    key: { kty: "AKP", alg: "ML-DSA-65", pub: Buffer.from(key.publicKey).toString("base64url") }, format: "jwk",
  } as any);
  const check = (signed: Uint8Array, by: Uint8Array, context: string) =>
    verify(null, signed, { key: publicKey, context: Buffer.from(context) } as any, by);
  assert.equal(check(message, signature, "quantum-safe-treasury-v1/auth"), true);
  assert.equal(check(message, signature, "something else"), false);

  const { args } = signTransfer(key, treasury, {
    amount: 10n * USDC, domain: 6, recipient: new Uint8Array(32), maxFee: 1n, reason: "low_balance", sequence: 3n, ledger: 100,
  });
  const transfer = scValToNative(args[0]);
  assert.deepEqual([transfer.sequence, transfer.valid_until], [3n, 160]);
  const signed = xdr.ScVal.scvVec([new Address(treasury).toScVal(), args[0]]).toXdr();
  const by = scValToNative(args[1]).signature;
  assert.equal(check(signed, by, "quantum-safe-treasury-v1/transfer"), true);
  assert.equal(check(signed, by, "quantum-safe-treasury-v1/auth"), false);

  const freeze = signFreeze(key, treasury, 100);
  assert.deepEqual([freeze.contract, freeze.fn, scValToNative(freeze.args[0])], [treasury, "freeze", 160]);
  const stop = xdr.ScVal.scvVec([new Address(treasury).toScVal(), freeze.args[0]]).toXdr();
  assert.equal(check(stop, scValToNative(freeze.args[1]).signature, "quantum-safe-treasury-v1/freeze"), true);
});
