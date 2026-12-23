// Drives the whole product on the local network and stops at the first surprise.
// Start the server first (npm run demo), on a network with no treasury yet.
import assert from "node:assert/strict";
import { get } from "node:http";
import { xdr } from "@stellar/stellar-sdk";
import {
  USDC, calls, evmToBytes32, fromHex, invokeArgs, keyFromSeed, signCall, toHex, type Call, type Key,
} from "../backend/src/treasury.ts";

const url = process.env.APP_URL ?? "http://127.0.0.1:4000";
const api = async (path: string, body?: unknown) => {
  const res = await fetch(`${url}/api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { ok: res.ok, code: res.status, ...(await res.json()) };
};
const until = async (what: string, check: (s: any) => boolean) => {
  for (let i = 0; i < 60; i++) {
    const s = await api("state");
    if (check(s)) return s;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`timed out waiting for: ${what}`);
};
const pass = (what: string, detail = "") => console.log(`ok  ${what}${detail && `  ${detail}`}`);

assert.match((await fetch(url)).headers.get("content-security-policy")!, /frame-ancestors 'none'/);
pass("no other site can put the page in a frame");
const strange = await new Promise((done, fail) =>
  get(`${url}/api/state`, { headers: { host: "evil.example" } }, (res) => done(res.resume().statusCode)).on("error", fail));
assert.equal(strange, 421);
pass("no other site's name reaches the server");
await fetch(`${url}//`);
assert.ok((await api("state")).ok);
pass("an odd address does not stop the server");

const owner = keyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
let s = await api("state");
assert.equal(s.network, "local", "this script is for the local network only");
assert.ok(!s.treasury, "a treasury already exists; stop the server, delete .local/local.json and start again");

const made = await api("setup", { owner: toHex(owner.publicKey) });
assert.ok(made.ok, made.error);
pass("treasury created", made.treasury);
assert.equal((await api("setup", { owner: toHex(owner.publicKey) })).code, 409);
pass("a second treasury is refused");

const as = async (key: Key, make: (t: string, s: any) => Call) => {
  const now = await api("state");
  const call = make(now.treasury, now.status);
  const auth = await signCall(key, now.treasury, call, now);
  return api("owner", { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") });
};
const must = async (what: string, make: (t: string, s: any) => Call) => {
  const r = await as(owner, make);
  assert.ok(r.ok, `${what}: ${r.error}`);
  pass(what, r.hash);
};

s = await until("agent to be blocked", (s) => /not approved/.test(s.thought));
assert.equal(s.transfers.length, 0);
pass("agent waits for the owner's approval");
const wallet = evmToBytes32(s.baseWallet);
await must("owner approves the Base wallet", (t) => calls.setDestination(t, wallet, true));

s = await until("first top-up", (s) => s.transfers[0]?.status === "arrived");
assert.equal(BigInt(s.remote) >= BigInt(s.floor), true);
assert.equal(BigInt(s.balance) + BigInt(s.transfers[0].amount), 1_000n * USDC);
pass("agent tops up the Base wallet", `${s.transfers[0].amount} by ${s.transfers[0].by} ${s.transfers[0].hash}`);

for (const [kind, want] of Object.entries({
  over_limit: "OverTransferLimit", wrong_address: "DestinationNotApproved", steal_usdc: "UnknownSigner",
  raise_limits: "UnknownSigner", forged_signature: "InvalidSignature",
})) {
  const r = await api("attack", { kind });
  assert.equal(r.blocked, true, `${kind} was not blocked`);
  assert.equal(r.reason, want, kind);
  pass(`attack blocked: ${kind}`, r.reason);
}
const stranger = await as(keyFromSeed(crypto.getRandomValues(new Uint8Array(32))), (t) => calls.setFrozen(t, true));
assert.equal(stranger.error, "UnknownSigner");
pass("a stranger's key is refused");
const free = calls.setFrozen(s.treasury, true);
const { rootInvocation } = await signCall(owner, s.treasury, free, s);
const unsigned = new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation,
});
assert.equal((await api("owner", { call: invokeArgs(free).toXdr("base64"), auth: unsigned.toXdr("base64") })).error, "UnknownSigner");
pass("a call without a signature is refused");

await must("owner freezes", (t) => calls.setFrozen(t, true));
assert.ok((await api("demo/spend", { amount: 60 })).ok);
await until("frozen", (s) => /froze/.test(s.thought));
pass("agent stops while frozen");
s = await api("state");
const withdraw = calls.withdraw(s.treasury, s.status.usdc, s.status.messenger, 5n * USDC);
const once = {
  call: invokeArgs(withdraw).toXdr("base64"), auth: (await signCall(owner, s.treasury, withdraw, s)).toXdr("base64"),
};
const first = await api("owner", once);
assert.ok(first.ok, first.error);
pass("owner withdraws while frozen", first.hash);
// Someone who saw an error signs the same withdrawal anew.
const held = await as(owner, () => withdraw);
assert.equal(held.code, 409);
assert.match(held.error, /went through/);
assert.equal((await api("owner", once)).ok, false);
assert.equal(BigInt((await api("state")).balance), BigInt(s.balance) - 5n * USDC);
pass("trying the same withdrawal again does not pay twice", held.error);

const { agent } = await api("agent-key", {});
await must("owner gives the agent a new key", (t) => calls.setAgent(t, fromHex(agent)));
assert.equal((await api("state")).status.agent, agent);
await must("owner unfreezes", (t) => calls.setFrozen(t, false));
s = await until("second top-up", (s) => s.transfers.length === 2 && s.transfers[0].status === "arrived");
pass("agent tops up again", `${s.transfers[0].amount} by ${s.transfers[0].by} ${s.transfers[0].hash}`);

const exposure = BigInt(s.status.usage.exposure);
await must("owner lowers the outside limit", (t, st) =>
  calls.setPolicy(t, {
    per_transfer: BigInt(st.policy.per_transfer), per_day: BigInt(st.policy.per_day),
    max_exposure: exposure, max_fee: BigInt(st.policy.max_fee),
  }));
assert.ok((await api("demo/spend", { amount: 60 })).ok);
await until("exposure limit", (s) => /exposure limit/.test(s.thought));
pass("agent stops at the outside limit");
const clear = (t: string) => calls.recordReturn(t, 60n * USDC);
await must("owner clears 60 USDC that was spent", clear);
assert.equal((await as(owner, clear)).error, "InvalidAmount");
pass("signing the same return again does not count twice");
s = await until("third top-up", (s) => s.transfers.length === 3 && s.transfers[0].status === "arrived");
assert.ok(BigInt(s.status.usage.exposure) <= exposure);
pass("agent continues inside the limit", `${s.transfers[0].amount} by ${s.transfers[0].by} ${s.transfers[0].hash}`);
const own = s.status.messenger;
await must("owner withdraws everything", (t) => calls.withdrawAll(t, own));
assert.equal((await api("state")).balance, "0");
const nothing = await as(owner, (t) => calls.withdrawAll(t, own));
assert.equal(nothing.error, "InvalidAmount");
pass("an empty treasury has nothing to withdraw", nothing.error);
console.log("everything worked");
