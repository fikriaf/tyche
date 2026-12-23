import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeToScVal, StrKey } from "@stellar/stellar-sdk";
import { movement } from "../src/history.ts";
import { clean } from "../src/rates.ts";

const MINE = StrKey.encodeContract(Buffer.alloc(32, 1)), OTHER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const word = (name: string) => nativeToScVal(name, { type: "symbol" });
const address = (text: string) => nativeToScVal(text, { type: "address" });
const read = (topic: unknown[], value: unknown) => {
  const found = movement({ id: "1", txHash: "ab", ledgerClosedAt: "2026-12-22T00:00:00Z", topic, value } as Parameters<typeof movement>[0], MINE);
  return found && [found.out, found.other, found.amount];
};
const amount = nativeToScVal(25_0000000n, { type: "i128" });

test("payments, mints and burns become money in or out", () => {
  assert.deepEqual(read([word("transfer"), address(OTHER), address(MINE), nativeToScVal("USDC:G")], amount), [false, OTHER, "250000000"]);
  assert.deepEqual(read([word("transfer"), address(MINE), address(OTHER), nativeToScVal("USDC:G")], amount), [true, OTHER, "250000000"]);
  assert.deepEqual(read([word("mint"), address(MINE), nativeToScVal("USDC:G")], amount), [false, null, "250000000"]);
  assert.deepEqual(read([word("burn"), address(MINE), nativeToScVal("USDC:G")], amount), [true, null, "250000000"]);
  assert.equal(read([word("transfer"), address(MINE), address(MINE)], amount), null);
  assert.equal(read([word("transfer"), address(MINE), address(OTHER)], nativeToScVal(0n, { type: "i128" })), null);
});
test("a payment with a memo keeps its amount", () => {
  const value = nativeToScVal({ amount: 25_0000000n, to_muxed_id: 7n }, { type: { amount: ["symbol", "i128"], to_muxed_id: ["symbol", "u64"] } });
  assert.deepEqual(read([word("transfer"), address(OTHER), address(MINE)], value), [false, OTHER, "250000000"]);
});

test("only sane exchange rates get through", () => {
  const answer = { base: "USD", date: "2026-12-22", rates: { IDR: 18430, EUR: -1, "<b>": 2, JPY: "161" } };
  assert.deepEqual(clean(answer), { date: "2026-12-22", rates: { IDR: 18430 } });
  for (const bad of [null, "<html>", { ...answer, base: "EUR" }, { ...answer, date: "today" }, { ...answer, rates: {} }])
    assert.throws(() => clean(bad));
});
