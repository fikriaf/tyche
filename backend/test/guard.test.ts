import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { isOwnHost, knownHost, refusal } from "../src/guard.ts";
import { USDC, calls } from "../src/treasury.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const treasury = contract(1), usdc = contract(2), other = contract(3);

test("only this server's names and plain addresses may call the API", () => {
  for (const good of ["127.0.0.1:4000", "localhost:4000", "[::1]:4000", "192.168.1.5:4300", "treasury.test"])
    assert.ok(knownHost(good, "treasury.test"), good);
  for (const bad of [undefined, "", "evil.example:4000", "127.0.0.1.evil.example"]) assert.ok(!knownHost(bad, "127.0.0.1"), bad);
});

test("a sign-in made for another server's address opens nothing here", () => {
  const here = { address: "::ffff:10.0.0.7", port: 4000 };
  for (const good of ["10.0.0.7:4000", "127.0.0.1:4401", "localhost:4000", "[::1]:4000", "treasury.test"]) assert.ok(isOwnHost(good, "treasury.test", here), good);
  for (const bad of [undefined, "", "10.0.0.66:4000", "10.0.0.7:5000", "10.0.0.7", "[fe80::1]:4000", "evil.example:4000"])
    assert.ok(!isOwnHost(bad, "treasury.test", here), bad);
});

test("relays only owner actions and USDC withdrawals", () => {
  const withdrawal = calls.withdraw(treasury, usdc, other, USDC);
  assert.ok(!refusal(calls.setFrozen(treasury, true), treasury, usdc));
  assert.ok(!refusal(withdrawal, treasury, usdc));
  assert.ok(!refusal(calls.withdrawAll(treasury, other), treasury, usdc));
  assert.ok(refusal(calls.withdrawAll(other, other), treasury, usdc));
  assert.ok(refusal({ ...withdrawal, fn: "approve" }, treasury, usdc));
  assert.ok(refusal({ ...withdrawal, contract: other }, treasury, usdc));
  assert.ok(refusal({ contract: treasury, fn: "status", args: [] }, treasury, usdc));
  // Nobody else's money, no money at all, and no place that it can't come back from.
  assert.ok(refusal(calls.withdraw(other, usdc, other, USDC), treasury, usdc));
  for (const amount of [0n, -5n]) assert.ok(refusal(calls.withdraw(treasury, usdc, other, amount), treasury, usdc), String(amount));
  for (const [to, why] of [[treasury, /nothing would move/], [usdc, /would be lost/]] as const) {
    assert.match(refusal(calls.withdraw(treasury, usdc, to, USDC), treasury, usdc)!, why);
    assert.match(refusal(calls.withdrawAll(treasury, to), treasury, usdc)!, why);
  }
});

test("relays the owner's orders to this server's purse only", () => {
  const purse = contract(4);
  for (const call of [calls.setPurseLimits(purse, { per_payment: USDC, per_day: USDC }), calls.setPayee(purse, other, true), calls.takeBack(purse)]) {
    assert.ok(!refusal(call, treasury, usdc, purse), call.fn);
    assert.ok(refusal(call, treasury, usdc), call.fn);
    assert.ok(refusal({ ...call, contract: other }, treasury, usdc, purse), call.fn);
    assert.ok(refusal({ ...call, contract: treasury }, treasury, usdc, purse), call.fn);
  }
  assert.ok(refusal({ contract: purse, fn: "status", args: [] }, treasury, usdc, purse));
  assert.ok(refusal({ ...calls.setFrozen(treasury, true), contract: purse }, treasury, usdc, purse));
});
