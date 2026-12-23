import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { knownHost, ownerMay } from "../src/guard.ts";
import { USDC, calls } from "../src/treasury.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const treasury = contract(1), usdc = contract(2), other = contract(3);

test("only this server's names and plain addresses may call the API", () => {
  for (const good of ["127.0.0.1:4000", "localhost:4000", "[::1]:4000", "192.168.1.5:4300", "treasury.test"])
    assert.ok(knownHost(good, "treasury.test"), good);
  for (const bad of [undefined, "", "evil.example:4000", "127.0.0.1.evil.example"]) assert.ok(!knownHost(bad, "127.0.0.1"), bad);
});

test("relays only owner actions and USDC withdrawals", () => {
  const withdrawal = calls.withdraw(treasury, usdc, other, USDC);
  assert.ok(ownerMay(calls.setFrozen(treasury, true), treasury, usdc));
  assert.ok(ownerMay(withdrawal, treasury, usdc));
  assert.ok(ownerMay(calls.withdrawAll(treasury, other), treasury, usdc));
  assert.ok(!ownerMay(calls.withdrawAll(other, other), treasury, usdc));
  assert.ok(!ownerMay({ ...withdrawal, fn: "approve" }, treasury, usdc));
  assert.ok(!ownerMay({ ...withdrawal, contract: other }, treasury, usdc));
  assert.ok(!ownerMay({ contract: treasury, fn: "status", args: [] }, treasury, usdc));
});

test("relays the owner's orders to this server's purse only", () => {
  const purse = contract(4);
  for (const call of [calls.setPurseLimits(purse, { per_payment: USDC, per_day: USDC }), calls.setPayee(purse, other, true), calls.takeBack(purse)]) {
    assert.ok(ownerMay(call, treasury, usdc, purse), call.fn);
    assert.ok(!ownerMay(call, treasury, usdc), call.fn);
    assert.ok(!ownerMay({ ...call, contract: other }, treasury, usdc, purse), call.fn);
    assert.ok(!ownerMay({ ...call, contract: treasury }, treasury, usdc, purse), call.fn);
  }
  assert.ok(!ownerMay({ contract: purse, fn: "status", args: [] }, treasury, usdc, purse));
  assert.ok(!ownerMay({ ...calls.setFrozen(treasury, true), contract: purse }, treasury, usdc, purse));
});
