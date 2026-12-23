import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { test } from "node:test";
import { Address, StrKey, buildAuthorizationEntryPreimage, hash, scValToNative, xdr } from "@stellar/stellar-sdk";
import { advise, decide, type View } from "../src/agent.ts";
import { feeFromQuote } from "../src/remote.ts";
import { USDC, calls, evmToBytes32, keyFromSeed, signCall, signTransfer } from "../src/treasury.ts";

const usdc = (n: number) => BigInt(Math.round(n * 1e6)) * 10n;
const view = (over: Partial<View> = {}): View => ({
  floor: usdc(50), target: usdc(100), remote: usdc(20), inFlight: 0n, treasury: usdc(1000), fee: usdc(0.02),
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
    assert.ok(!d.send && d.blocked, JSON.stringify(d.why));
  }
});

test("AI advice is used only inside the allowed range", async () => {
  const v = view();
  const rule = decide(v);
  assert.ok(rule.send);
  const ask = (content: string, ok = true) =>
    advise(v, rule, {
      key: "test", model: "test",
      fetch: (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: ok ? 200 : 500 })) as typeof fetch,
    });
  assert.deepEqual(await ask('```json\n{"amount": 45, "why": "enough for today"}\n```'), {
    amount: usdc(45), why: "enough for today", by: "ai",
  });
  for (const bad of ['{"amount": 5000, "why": "x"}', '{"amount": -5}', '{"amount": "lots"}', '{"amount": 1}', "no", ""])
    assert.equal((await ask(bad)).by, "rule", bad);
  assert.equal((await ask('{"amount": 45}', false)).amount, rule.amount);
  assert.equal((await advise(v, rule, { model: "test" })).by, "rule");
});

test("reads Circle's fee quote", () => {
  const quotes = [
    { finalityThreshold: 1000, minimumFee: 1, forwardFee: { med: 1 } },
    { finalityThreshold: 2000, minimumFee: 1.5, forwardFee: { med: 200_000 } },
  ];
  assert.equal(feeFromQuote(quotes, usdc(100)), usdc(0.015) + usdc(0.2));
  assert.throws(() => feeFromQuote([], 1n));
});

test("rejects malformed Base addresses", () => {
  assert.equal(evmToBytes32("0x" + "ab".repeat(20)).length, 32);
  for (const bad of ["", "0x12", "0x" + "zz".repeat(20), "ab".repeat(20)]) assert.throws(() => evmToBytes32(bad));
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
    amount: 10n * USDC, recipient: new Uint8Array(32), maxFee: 1n, reason: "low_balance", sequence: 3n, ledger: 100,
  });
  const transfer = scValToNative(args[0]);
  assert.deepEqual([transfer.sequence, transfer.valid_until], [3n, 160]);
  const signed = xdr.ScVal.scvVec([new Address(treasury).toScVal(), args[0]]).toXdr();
  const by = scValToNative(args[1]).signature;
  assert.equal(check(signed, by, "quantum-safe-treasury-v1/transfer"), true);
  assert.equal(check(signed, by, "quantum-safe-treasury-v1/auth"), false);
});
