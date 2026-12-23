import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey, xdr } from "@stellar/stellar-sdk";
import { knownHost, ownerMay, pathOf, signedFor } from "../src/guard.ts";
import { USDC, calls, invokeArgs, keyFromSeed, signCall } from "../src/treasury.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const treasury = contract(1), usdc = contract(2), other = contract(3);
const own = { host: "127.0.0.1", port: 4000 };

test("odd paths are refused, not thrown", () => {
  for (const bad of ["//", "//["]) assert.equal(pathOf(bad), null);
  assert.equal(pathOf("/dashboard?x=1"), "/dashboard");
});

test("only this computer's names may call the API", () => {
  for (const good of ["127.0.0.1:4000", "localhost:4000", "[::1]:4000"]) assert.ok(knownHost(good, own));
  for (const bad of [undefined, "", "evil.example:4000", "127.0.0.1", "127.0.0.1:4001"]) assert.ok(!knownHost(bad, own));
});

test("relays only what the treasury's owner signed", async () => {
  const freeze = calls.setFrozen(treasury, true);
  const network = { passphrase: "test", ledger: 100 };
  const key = keyFromSeed(new Uint8Array(32).fill(7));
  const signed = await signCall(key, treasury, freeze, network);
  assert.ok(signedFor(signed, treasury));
  assert.ok(!signedFor(await signCall(key, other, freeze, network), treasury));
  // No signature at all: the fee payer would stand in for the missing one.
  const unsigned = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invokeArgs(freeze)),
      subInvocations: [],
    }),
  });
  assert.ok(!signedFor(unsigned, treasury));
});

test("relays only owner actions and USDC withdrawals", () => {
  const withdrawal = calls.withdraw(treasury, usdc, other, USDC);
  assert.ok(ownerMay(calls.setFrozen(treasury, true), treasury, usdc));
  assert.ok(ownerMay(withdrawal, treasury, usdc));
  assert.ok(!ownerMay({ ...withdrawal, fn: "approve" }, treasury, usdc));
  assert.ok(!ownerMay({ ...withdrawal, contract: other }, treasury, usdc));
  assert.ok(!ownerMay({ contract: treasury, fn: "status", args: [] }, treasury, usdc));
});
