// Without a session the server says nothing and does nothing. Real requests against the real server (app.ts).
import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync } from "node:fs";
import { after, before, test } from "node:test";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Networks } from "@stellar/stellar-sdk";
import { calls, fromHex, invokeArgs, signCall, signIn, toHex, type Key } from "../src/treasury.ts";
import {
  App, DAY, HOUR, KNOWN, MINUTE, SESSION, contract, cookies, host, isIn, listen, me, owner, rpc, signInTo, signUp, stranger, treasury, withKey, type Headers,
} from "./app.ts";

const empty = new App("new", false), old = new App("old", true), served = new App("served", true, { DOMAIN: "treasury.example.com" });
let session: Headers = {};
before(async () => {
  await listen(rpc);
  await Promise.all([empty.start(), old.start(), served.start()]);
});
after(() => {
  rpc.close();
  for (const app of [empty, old, served]) app.clean();
});

// ---------- without a session ----------

const OPEN = ["GET /api/account", "POST /api/account/sign-up", "POST /api/account/sign-in", "POST /api/account/join", "GET /api/account/challenge", "POST /api/account/key"];

test("every route asks for a session, except the ones that open it", async () => {
  for (const app of [empty, old]) {
    assert.ok(app.routes.includes("GET /api/state") && app.routes.length > 10);
    for (const route of app.routes) {
      const reply = await app.ask(route);
      if (OPEN.includes(route)) assert.notEqual(reply.code, 401, route);
      else assert.deepEqual([reply.code, reply.body], [401, { error: "Sign in first." }], route);
    }
  }
  assert.deepEqual((await old.ask("GET /api/account")).body, (await empty.ask("GET /api/account")).body);
});

test("a session that was never given out does not count", async () => {
  const name = cookies(await signUp(empty), SESSION).cookie.split("=")[0];
  for (const token of ["", "0", "undefined", "0".repeat(64), "__proto__", "constructor"])
    assert.ok(!(await isIn(empty, { cookie: `${name}=${token}` })), token);
});

test("nothing but the owner's freeze is relayed without a session, and nothing is given away", async () => {
  const network = { passphrase: Networks.STANDALONE, ledger: 1_000 };
  const relay = async (key: Key, call: Parameters<typeof signCall>[2]) => ({
    call: invokeArgs(call).toXdr("base64"), auth: (await signCall(key, treasury, call, network)).toXdr("base64"),
  });
  const freeze = calls.setFrozen(treasury, true);
  const { auth } = await relay(owner, freeze);
  for (const body of [
    await relay(stranger, freeze),
    { ...(await relay(owner, calls.setFrozen(treasury, false))), auth },
    await relay(owner, { ...freeze, contract: contract(5) }),
    await relay(owner, { ...freeze, fn: "status", args: [] }),
    await relay(owner, calls.setFrozen(treasury, false)),
    { call: "junk", auth: "junk" },
  ]) for (const app of [empty, old]) assert.deepEqual((await app.ask("POST /api/owner", body)).body, { error: "Sign in first." });
  // withdraw.test.ts relays real ones.
});

// ---------- sign up ----------

test("signing up takes the code from the server's log", async () => {
  assert.match(old.code()!, /^([0-9a-f]{4}-){4}[0-9a-f]{4}$/);
  for (const code of [undefined, "", "0000-0000-0000-0000-0000", empty.code(), `${old.code()}0`])
    assert.equal((await signUp(old, { code: code ?? null })).code, 403, code);
  for (const wrong of [
    { password: "elevenchars" }, { password: "x".repeat(257) }, { password: undefined }, { password: 123456789012 }, { name: " " }, { name: "n".repeat(65) },
  ]) assert.equal((await signUp(old, wrong)).code, 400, JSON.stringify(wrong));
  assert.deepEqual((await old.ask("GET /api/account")).body, { exists: false, team: false });
});

test("the first sign up claims the server, and an old treasury stays as it was", async () => {
  // Two at once with the right code: one wins.
  const both = await Promise.all([signUp(old), signUp(old, { name: "Eve" })]);
  assert.deepEqual(both.map((r) => r.code).sort(), [200, 409]);
  const won = both.find((r) => r.code === 200)!;
  session = cookies(won);
  assert.equal((await old.ask("GET /api/state", {}, session)).body.treasury, treasury);
  assert.equal((await signUp(old, { name: "Eve" })).code, 409);
  assert.deepEqual((await old.ask("GET /api/account")).body, { exists: true, team: false });
  assert.equal(typeof (await old.ask("GET /api/account", {}, session)).body.name, "string");
  if (won === both[1]) me.name = "Eve";
});

test("the cookie is out of reach of scripts and other sites, and the disk holds no password", async () => {
  const plain = (await signInTo(old)).headers["set-cookie"]!, safe = (await signInTo(old, {}, { origin: "https://treasury.test" })).headers["set-cookie"]!;
  for (const cookie of [...plain, ...safe]) assert.match(cookie, /; HttpOnly; SameSite=Strict; Path=\/api; Max-Age=\d+/);
  assert.ok(plain.every((c) => !c.includes("Secure")) && safe.every((c) => c.endsWith("; Secure")));
  const saved = readFileSync(old.file("-account"), "utf8");
  assert.ok(!saved.includes(me.password));
  assert.equal(statSync(old.file("-account")).mode & 0o777, 0o600);
  const token = session.cookie.match(/=(\w+)/)![1];
  for (const text of [saved, old.said]) assert.ok(!text.includes(token) && !text.includes(me.password));
});

// ---------- sign in and out ----------

test("a wrong name and a wrong password look the same and take the same time", async () => {
  const time = async (over: object) => {
    const start = await old.wait(0);
    const { code, body } = await signInTo(old, over);
    return { ms: (await old.wait(0)) - start, answer: { code, body } };
  };
  const name = await time({ name: "nobody" }), password = await time({ password: "not the password" });
  assert.deepEqual(name.answer, { code: 403, body: { error: "Wrong name or password." } });
  assert.deepEqual(password.answer, name.answer);
  assert.ok(name.ms > password.ms / 2 && password.ms > name.ms / 2, `${name.ms} ms and ${password.ms} ms`);
  assert.equal((await signInTo(old, { name: ` ${me.name.toUpperCase()} ` })).code, 200);
});

test("a new sign in gets a new token, and signing out ends only that session", async () => {
  const first = await signInTo(old), second = await signInTo(old, {}, cookies(first));
  assert.notEqual(cookies(first, SESSION).cookie, cookies(second, SESSION).cookie);
  assert.ok(!(await isIn(old, cookies(first))), "the replaced session still works");
  assert.ok(await isIn(old, cookies(second)));
  const out = await old.ask("POST /api/account/sign-out", {}, cookies(second));
  assert.equal(out.code, 200);
  assert.match(out.headers["set-cookie"]![0], /^\w+=; .*Max-Age=0/);
  assert.ok(!(await isIn(old, cookies(second))));
  assert.ok(await isIn(old, session));
});

test("another site can't use the session", async () => {
  for (const site of ["cross-site", "same-site"]) for (const route of ["GET /api/state", "POST /api/account/sign-in", "POST /api/request"])
    assert.equal((await old.ask(route, me, { ...session, "sec-fetch-site": site })).code, 403, `${site} ${route}`);
  assert.equal((await old.ask("POST /api/account/sign-out", {}, { ...session, "content-type": "text/plain" })).code, 415);
  assert.equal((await old.ask("GET /api/state", {}, { ...session, host: "evil.example" })).code, 421);
  assert.ok(await isIn(old, { ...session, "sec-fetch-site": "same-origin" }));
});

test("changing the password ends every other session", async () => {
  const [here, other] = [cookies(await withKey(old, owner)), cookies(await withKey(old, owner))];
  const next = "a different long password";
  const change = (password: string, next: string, headers: Headers) => old.ask("POST /api/account/password", { password, next }, headers);
  assert.equal((await change("not the password", next, here)).code, 403);
  assert.equal((await change(me.password, "short", here)).code, 400);
  assert.ok(await isIn(old, other));
  const done = await change(me.password, next, here);
  assert.equal(done.code, 200);
  for (const gone of [here, other, session]) assert.ok(!(await isIn(old, gone)));
  assert.equal((await signInTo(old)).code, 403);
  me.password = next;
  session = cookies(done);
  assert.ok(await isIn(old, session));
});

// ---------- guessing ----------

test("guessing slows a stranger down but not the owner's browser or key", async () => {
  await old.wait(2 * HOUR); // forgets the mistakes above
  const known = cookies(await signInTo(old), KNOWN);
  for (let i = 0; i < 5; i++) assert.equal((await signInTo(old, { password: `guess number ${i}` })).code, 403);
  const refused = await signInTo(old);
  assert.equal(refused.code, 429, "the sixth guess was checked");
  assert.match(refused.body.error, /Wait \d+ seconds/);
  // A mark that someone made up is a stranger's.
  assert.equal((await signInTo(old, {}, { cookie: known.cookie.replace(/.$/, (c) => (c === "0" ? "1" : "0")) })).code, 429);
  assert.equal((await signInTo(old, {}, known)).code, 200);
  assert.equal((await withKey(old, owner)).code, 200);
  await old.wait(MINUTE);
  assert.equal((await signInTo(old, { password: "one more guess" })).code, 403);
  assert.equal((await signInTo(old)).code, 429);
  await old.wait(MINUTE);
  assert.equal((await signInTo(old)).code, 200);
});

test("guesses at the same moment are not checked side by side", async () => {
  await old.wait(2 * HOUR);
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => signInTo(old, { password: `guess number ${i}` })));
  assert.ok(all.filter((r) => r.code === 403).length <= 5);
  assert.ok(all.every((r) => r.code === 403 || r.code === 429));
});

// ---------- the owner's key ----------

test("the owner's key opens a session, and nothing else does", async () => {
  assert.ok(await isIn(old, cookies(await withKey(old, owner))));
  assert.equal((await withKey(old, stranger)).code, 403);
  assert.equal((await withKey(empty, owner)).code, 403);
  const forged = [
    (p: any) => ({ ...p, signature: "00".repeat(3309) }), (p: any) => ({ ...p, key: toHex(stranger.publicKey) }), () => ({}),
    (p: any) => ({ ...p, challenge: `${p.challenge}0` }), (p: any) => ({ ...p, challenge: `9${p.challenge}` }),
  ];
  for (const change of forged) assert.equal((await withKey(old, owner, change)).code, 403);
  // Another server passes on our challenge to get in here.
  assert.equal((await withKey(old, owner, undefined, "evil.example")).code, 403);
  // And under its own address, for which the signer app did sign.
  const { challenge } = (await old.ask("GET /api/account/challenge")).body, at = "10.0.0.66:4000";
  assert.equal((await old.ask("POST /api/account/key", signIn(owner, at, challenge), { host: at })).code, 403);
});

test("a challenge works once and for a minute", async () => {
  const { challenge } = (await old.ask("GET /api/account/challenge")).body;
  const proof = signIn(owner, host(old), challenge);
  assert.equal((await old.ask("POST /api/account/key", proof)).code, 200);
  assert.equal((await old.ask("POST /api/account/key", proof)).code, 403);
  const late = (await old.ask("GET /api/account/challenge")).body.challenge;
  await old.wait(MINUTE + 1);
  assert.equal((await old.ask("POST /api/account/key", signIn(owner, host(old), late))).code, 403);
});

test("a signature for signing in is no order, and an order does not sign in", async () => {
  const context = (use: string) => ({ context: new TextEncoder().encode(`quantum-safe-treasury-v1/${use}`) });
  const { challenge } = (await old.ask("GET /api/account/challenge")).body;
  const said = new TextEncoder().encode(`${host(old)}\n${challenge}`);
  const { signature } = signIn(owner, host(old), challenge);
  assert.ok(ml_dsa65.verify(fromHex(signature), said, owner.publicKey, context("sign-in")));
  for (const use of ["auth", "transfer", "freeze", "new-owner"]) {
    assert.ok(!ml_dsa65.verify(fromHex(signature), said, owner.publicKey, context(use)), use);
    const order = toHex(ml_dsa65.sign(said, owner.secretKey, context(use)));
    assert.equal((await old.ask("POST /api/account/key", { challenge, key: toHex(owner.publicKey), signature: order })).code, 403, use);
  }
});

// ---------- time ----------

test("a session ends a day after its last use, and after a week in any case", async () => {
  const [left, open, used] = [cookies(await withKey(old, owner)), cookies(await withKey(old, owner)), cookies(await withKey(old, owner))];
  const idle = async () => (await old.ask("GET /api/state?idle", {}, open)).code;
  for (let day = 0; day < 7; day++) {
    await old.wait(DAY - 2 * MINUTE);
    assert.ok(await isIn(old, used), `day ${day}`);
    if (!day) assert.equal(await idle(), 200);
    if (day === 1) {
      assert.ok(!(await isIn(old, left)), "unused for two days");
      assert.equal(await idle(), 401, "a page that nobody touches kept its session");
    }
  }
  await old.wait(15 * MINUTE);
  assert.ok(!(await isIn(old, used)), "older than a week");
});

test("a lost password: without the account's file the server starts with a new code and the same treasury", async () => {
  await old.stop();
  await old.start();
  assert.equal(old.code(), undefined);
  assert.ok(!(await isIn(old, session)));
  assert.equal((await signInTo(old)).code, 200);
  await old.stop();
  rmSync(old.file("-account"));
  await old.start();
  assert.equal((await signUp(old, { code: empty.code() })).code, 403);
  const again = await signUp(old, { password: "my new long password" });
  assert.equal((await old.ask("GET /api/state", {}, cookies(again))).body.treasury, treasury);
});

test("behind a proxy: its name opens the server, and one guesser does not lock out the others", async () => {
  const at = "treasury.example.com", from = (ip: string) => ({ host: at, "x-forwarded-for": ip });
  const page = await served.ask("GET /api/account", {}, { host: at });
  assert.deepEqual([page.code, page.headers["strict-transport-security"]], [200, "max-age=31536000"]);
  assert.equal((await served.ask("GET /api/account", {}, { host: "evil.example" })).code, 421);
  const { challenge } = (await served.ask("GET /api/account/challenge")).body;
  assert.equal((await served.ask("POST /api/account/key", signIn(owner, at, challenge), { host: "evil.example" })).code, 421);
  assert.equal((await served.ask("POST /api/account/key", signIn(owner, at, challenge), { host: at })).code, 200);

  assert.equal((await signUp(served)).code, 200);
  // What a guesser puts in front of the list does not make a new caller, and neither does another address of one network.
  for (let i = 0; i < 5; i++)
    assert.equal((await signInTo(served, { password: `guess number ${i}` }, from(`10.0.0.${i}, 2001:db8:1:2::${i}`))).code, 403);
  assert.equal((await signInTo(served, {}, from("2001:db8:1:2:9:9:9:9"))).code, 429);
  assert.equal((await signInTo(served, {}, from("2001:db8:1:3::1"))).code, 200);
});

test("the server writes down who did what, without anything secret", async () => {
  await old.wait(2 * HOUR);
  const password = "my new long password"; // from the test before
  const session = cookies(await signInTo(old, { password })), byKey = cookies(await withKey(old, owner)), call = invokeArgs(calls.setFrozen(treasury, false)).toXdr("base64");
  await old.ask("POST /api/request", { call }, session);
  await old.ask("POST /api/request", { call: "junk", password: "said by mistake" }, byKey);
  await old.ask("GET /api/state", {}, session);
  await old.ask("POST /api/request", { call }); // a stranger
  const lines = old.activity().slice(-4);
  assert.deepEqual(lines.map(({ who, did, failed }) => [who, did, failed]), [
    ["account", "signed in", undefined], ["owner key", "signed in", undefined],
    ["account", "/api/request", undefined], ["owner key", "/api/request", true],
  ]);
  assert.match(lines[2].call, /unfreeze/i);
  assert.ok(Math.abs(Date.parse(lines[0].at) - Date.now()) < 365 * DAY);
  for (let i = 0; i < 6; i++) await signInTo(old, { password: `guess number ${i}` });
  assert.deepEqual([old.activity().at(-1).who, old.activity().at(-1).did], ["127.0.0.1", "used up the free tries at a password or a link"]);
  const all = JSON.stringify(old.activity());
  for (const secret of [password, "guess number", "said by mistake", session.cookie.split("=")[1].slice(0, 20)]) assert.ok(!all.includes(secret), secret);
  assert.equal(statSync(old.file("-activity") + "l").mode & 0o777, 0o600);
});
