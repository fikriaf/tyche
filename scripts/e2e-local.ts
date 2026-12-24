// Drives the whole product on the local network and stops at the first surprise.
// Start the server first (npm run demo), on a network with no treasury and no account yet. Then, with the code it printed:
//   SETUP_CODE=... node scripts/e2e-local.ts
import assert from "node:assert/strict";
import { get } from "node:http";
import { xdr } from "@stellar/stellar-sdk";
import {
  USDC, calls, fromHex, invokeArgs, keyFromSeed, signCall, toBytes32, toHex, type Call, type Key,
} from "../backend/src/treasury.ts";
import { withKey } from "../examples/session.ts";

const url = process.env.APP_URL ?? "http://127.0.0.1:4000";
let session = { cookie: "" };
const api = async (path: string, body?: unknown, headers = session) => {
  const res = await fetch(`${url}/api/${path}`, body === undefined ? { headers } : {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  if (/^account\/(sign-up|sign-in|password)$/.test(path) && res.ok)
    session = { cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") };
  return { ok: res.ok, code: res.status, ...(await res.json()) };
};
const until = async (what: string, check: (s: any) => boolean) => {
  for (let i = 0; i < 180; i++) {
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
assert.ok((await api("account")).ok);
pass("an odd address does not stop the server");

for (const [path, body] of [["state"], ["money"], ["setup", {}], ["request", {}], ["agent-key", {}], ["purse", {}], ["pay", {}]] as [string, object?][])
  assert.equal((await api(path, body)).code, 401, path);
pass("without a session the server says and does nothing");
const me = { name: "e2e", password: toHex(crypto.getRandomValues(new Uint8Array(16))) };
assert.equal((await api("account/sign-up", { ...me, code: "0000" })).code, 403);
pass("a wrong setup code is refused");
const signedUp = await api("account/sign-up", { ...me, code: process.env.SETUP_CODE });
assert.ok(signedUp.ok, `${signedUp.error} Give the code from the server's log as SETUP_CODE. To start over, stop the server and delete .local/local-account.json.`);
assert.equal((await api("account/sign-up", { ...me, code: process.env.SETUP_CODE })).code, 409);
pass("the first sign up claims the server, and there is no second");
assert.equal((await api("account/sign-in", { ...me, password: "not the password" })).code, 403);
const old = session;
assert.ok((await api("account/sign-out", {})).ok);
assert.equal((await api("state", undefined, old)).code, 401);
assert.ok((await api("account/sign-in", me)).ok);
pass("signing out ends the session, and the password opens a new one");

const owner = keyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
let s = await api("state");
assert.equal(s.ai, null, "AI is configured on this server; e2e-local expects rule-driven behavior and must not spend provider money");
assert.equal(s.network, "local", "this script is for the local network only");
assert.ok(!s.treasury, "a treasury already exists; stop the server, delete .local/local.json and start again");

const made = await api("setup", { owner: toHex(owner.publicKey) });
assert.ok(made.ok, made.error);
pass("treasury created", made.treasury);
assert.equal((await api("setup", { owner: toHex(owner.publicKey) })).code, 409);
pass("a second treasury is refused");
assert.ok((await api("state", undefined, await withKey(url, owner))).ok);
await assert.rejects(withKey(url, keyFromSeed(crypto.getRandomValues(new Uint8Array(32)))), /did not open/);
pass("the owner's key opens a session, and a stranger's does not");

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
const [BASE, ETHEREUM] = [6, 0];
const on = (s: any, domain: number) => s.wallets.find((w: any) => w.domain === domain);
const approve = (what: string, { domain, account }: any) =>
  must(what, (t) => calls.setDestination(t, domain, toBytes32(domain, account), true));
const arrived = (s: any, count: number) => s.transfers.length === count && s.transfers.every((t: any) => t.status === "arrived");
const spend = async (domain: number, amount: number) => assert.ok((await api("demo/spend", { domain, amount })).ok);

await approve("owner approves the Base wallet", on(s, BASE));
s = await until("first top-up", (s) => arrived(s, 1));
assert.ok(BigInt(on(s, BASE).balance) >= BigInt(on(s, BASE).floor));
assert.equal(BigInt(s.balance) + BigInt(s.transfers[0].amount), 1_000n * USDC);
pass("agent tops up the Base wallet", `${s.transfers[0].amount} by ${s.transfers[0].by} ${s.transfers[0].hash}`);
assert.equal(on(s, ETHEREUM).address, on(s, BASE).address, "the same address, so only the chain can tell them apart");
assert.deepEqual([on(s, ETHEREUM).approved, on(s, ETHEREUM).balance], [false, "0"]);
pass("the same address on Ethereum is not approved with it", on(s, ETHEREUM).thought);

await approve("owner approves the Ethereum wallet", on(s, ETHEREUM));
s = await until("top-up on Ethereum", (s) => arrived(s, 2));
assert.equal(s.transfers[0].domain, ETHEREUM);
assert.ok(BigInt(on(s, ETHEREUM).balance) >= BigInt(on(s, ETHEREUM).floor));
pass("agent tops up the Ethereum wallet", `${s.transfers[0].amount} by ${s.transfers[0].by} ${s.transfers[0].hash}`);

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

// ---------- the agent pays for something on the web ----------

const pay = (url: string) => api("pay", { url });
const refused = async (what: string, url: string, why: RegExp) => {
  const r = await pay(url);
  assert.equal(r.ok, false, what);
  assert.match(r.error, why, what);
  pass(`payment refused: ${what}`, r.error);
};
assert.ok((await api("purse", {})).ok);
assert.equal((await api("purse", {})).code, 409);
const { purse } = await api("state");
const [data, dear, unknown] = purse.demo.urls;
pass("purse created", purse.address);
await refused("nobody is approved yet", data, /not approved/);
await must("owner approves the shop as a payee", () => calls.setPayee(purse.address, purse.demo.payTo, true));
await refused("the purse is empty", data, /holds only 0 USDC/);
await must("owner funds the purse", (t, st) => calls.withdraw(t, st.usdc, purse.address, 10n * USDC));
const bought = await pay(data);
assert.ok(bought.ok, bought.error);
assert.equal(bought.paid.status, "paid");
assert.match(JSON.parse(bought.body).fee, /USDC$/);
pass("agent paid over x402 and got the data", `${bought.paid.hash}  ${bought.body}`);
const after = (await api("state")).purse;
assert.deepEqual([after.balance, after.paidToday], [String(10n * USDC - USDC / 100n), String(USDC / 100n)]);
assert.deepEqual([after.payments.length, after.payments[0].status, after.payments[0].delivered], [1, "paid", true]);
await refused("over the limit", dear, /at most 1 USDC at once/);
await refused("a payee nobody approved", unknown, /not approved/);
await refused("this computer's own network", "http://127.0.0.1:8000/", /https/);
await refused("a cloud's secret address", "https://169.254.169.254/", /private network/);
// The server's own checks aside, the contract refuses them too.
for (const [kind, want] of [["purse_over_limit", "OverPaymentLimit"], ["purse_stranger", "PayeeNotApproved"]]) {
  assert.deepEqual(await api("attack", { kind }), { ok: true, code: 200, blocked: true, reason: want });
  pass(`attack blocked: ${kind}`, want);
}
await must("owner lowers the purse's limits", () => calls.setPurseLimits(purse.address, { per_payment: USDC, per_day: USDC / 100n }));
await refused("over the limit per day", data, /per day/);
await must("owner raises them again", () => calls.setPurseLimits(purse.address, { per_payment: USDC, per_day: 5n * USDC }));
assert.equal((await as(keyFromSeed(crypto.getRandomValues(new Uint8Array(32))), () => calls.takeBack(purse.address))).error, "UnknownSigner");
pass("a stranger can't empty the purse");
assert.equal((await api("state")).purse.balance, after.balance);

const freeze = calls.setFrozen(s.treasury, true);
const signedFreeze = {
  call: invokeArgs(freeze).toXdr("base64"), auth: (await signCall(owner, s.treasury, freeze, s)).toXdr("base64"),
};
const frozen = await api("owner", signedFreeze, { cookie: "" });
assert.ok(frozen.ok, frozen.error);
pass("owner freezes without a session", frozen.hash);
assert.equal((await api("owner", signedFreeze, { cookie: "" })).code, 401);
pass("the same freeze can't be sent again");
await refused("the treasury is frozen", data, /Frozen/);
await spend(BASE, 60);
await spend(ETHEREUM, 60);
await until("frozen", (s) => /froze/.test(s.thought));
pass("agent stops while frozen");
s = await api("state");
const withdraw = calls.withdraw(s.treasury, s.status.usdc, s.status.messenger, 5n * USDC);
const once = {
  call: invokeArgs(withdraw).toXdr("base64"), auth: (await signCall(owner, s.treasury, withdraw, s)).toXdr("base64"),
};
assert.equal((await api("owner", once, { cookie: "" })).code, 401);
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
const later = await pay(data);
assert.ok(later.ok, later.error);
pass("agent pays with its new key", later.paid.hash);
await must("owner takes the purse's money back", () => calls.takeBack(purse.address));
assert.equal((await api("state")).purse.balance, "0");
s = await until("two more top-ups", (s) => arrived(s, 4));
assert.notEqual(s.transfers[0].domain, s.transfers[1].domain);
// Two transfers of the first round used most of the day's 250 USDC. The model may leave some of its share.
const [last, before] = s.transfers.map((t: any) => BigInt(t.amount));
assert.ok(last + before <= 50n * USDC && last <= 26n * USDC && before <= 26n * USDC, `${last} and ${before}`);
for (const d of [BASE, ETHEREUM]) assert.ok(BigInt(on(s, d).balance) >= BigInt(on(s, d).floor));
pass("the two wallets share what is left of the daily limit", `${before} and ${last}`);

const exposure = BigInt(s.status.usage.exposure);
await must("owner lowers the outside limit and raises the daily one", (t, st) =>
  calls.setPolicy(t, {
    per_transfer: BigInt(st.policy.per_transfer), per_day: 1_000n * USDC,
    max_exposure: exposure, max_fee: BigInt(st.policy.max_fee),
  }));
await spend(BASE, 60);
await until("exposure limit", (s) => /exposure limit/.test(s.thought));
pass("agent stops at the outside limit");
const clear = (t: string) => calls.recordReturn(t, 60n * USDC);
await must("owner clears 60 USDC that was spent", clear);
assert.equal((await as(owner, clear)).error, "InvalidAmount");
pass("signing the same return again does not count twice");
s = await until("fifth top-up", (s) => arrived(s, 5));
assert.ok(BigInt(s.status.usage.exposure) <= exposure);
pass("agent continues inside the limit", `${s.transfers[0].amount} by ${s.transfers[0].by} ${s.transfers[0].hash}`);
const own = s.status.messenger;
await must("owner withdraws everything", (t) => calls.withdrawAll(t, own));
assert.equal((await api("state")).balance, "0");
const nothing = await as(owner, (t) => calls.withdrawAll(t, own));
assert.equal(nothing.error, "InvalidAmount");
pass("an empty treasury has nothing to withdraw", nothing.error);
console.log("everything worked");
