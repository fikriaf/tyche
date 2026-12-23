// A team that Supabase Auth keeps: who gets in, what each role may do, and what happens when someone is shut out.
// The real Supabase Auth and its database run in Docker. `npm run check:team`
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { App, HOUR, KNOWN, MINUTE, cookies, isIn, listen, owner, rpc, signInTo, withKey, type Headers } from "../app.ts";

// ---------- Supabase Auth ----------

const DATABASE = "postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325";
const AUTH = "supabase/gotrue:v2.197.0@sha256:1736a63078f5922b198c4cbe50f80ab9a2d3b54fe8b7b6cfb2e9dc5dbbc12c6b";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const id = `tyche-team-${process.pid}`, secret = randomBytes(32).toString("hex");
const part = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part({ role: "service_role", iss: "supabase", exp: 4_000_000_000 })}`;
const key = `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
let url = "";

async function until(what: string, isDone: () => unknown) {
  for (let i = 0; i < 120; i++) {
    if (await Promise.resolve().then(isDone).catch(() => false)) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const isUp = () => until("Supabase Auth", async () => (await fetch(`${url}/health`)).ok);
/** What someone does in Supabase itself, past this server. */
async function inSupabase(method: string, path: string, body?: object) {
  const res = await fetch(`${url}${path}`, {
    method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  assert.ok(res.ok, `${method} ${path}: ${res.status}`);
  return res.json() as Promise<any>;
}

/** Between the server and Supabase, to lose an answer to something that was done. */
let loses = "";
const between = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const answer = await fetch(`${url}${req.url}`, {
    method: req.method, headers: { authorization: req.headers.authorization!, "content-type": "application/json" }, body: body || undefined,
  }).catch(() => undefined);
  if (!answer || (loses && `${req.method} ${req.url}`.startsWith(loses))) return res.destroy();
  res.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
});
const freePort = async () => {
  const free = createServer(), port = await listen(free);
  await new Promise((done) => free.close(done));
  return port;
};
/** Starts Supabase Auth next to the database. */
function startAuth(name: string, port: number, over: object = {}) {
  const settings = {
    API_EXTERNAL_URL: `http://127.0.0.1:${port}`, GOTRUE_API_HOST: "0.0.0.0", GOTRUE_API_PORT: "9999", GOTRUE_SITE_URL: "http://127.0.0.1",
    GOTRUE_DB_DRIVER: "postgres", GOTRUE_DB_DATABASE_URL: `postgres://supabase_auth_admin:local@${id}-db:5432/postgres`,
    GOTRUE_JWT_SECRET: secret, GOTRUE_JWT_ADMIN_ROLES: "service_role", GOTRUE_JWT_AUD: "authenticated",
    GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated", GOTRUE_DISABLE_SIGNUP: "true", ...over,
  };
  docker("run", "--detach", "--name", name, "--network", id, "--publish", `127.0.0.1:${port}:9999`,
    ...Object.entries(settings).flatMap(([name, value]) => ["--env", `${name}=${value}`]), AUTH);
}
const sql = (text: string) => docker("exec", `${id}-db`, "psql", "-h", "127.0.0.1", "-U", "supabase_auth_admin", "postgres", "-c", text);

let app: App, open: App | undefined;
before(async () => {
  const port = await freePort();
  url = `http://127.0.0.1:${port}`;
  docker("network", "create", id);
  docker("run", "--detach", "--name", `${id}-db`, "--network", id, "--env", "POSTGRES_USER=supabase_auth_admin", "--env", "POSTGRES_PASSWORD=local", "--env", "POSTGRES_DB=postgres", DATABASE);
  await until("the database", () => sql("create schema if not exists auth; alter role supabase_auth_admin set search_path = auth") || true);
  sql("create role postgres");
  startAuth(`${id}-auth`, port);
  await Promise.all([isUp(), listen(rpc), listen(between)]);
  app = new App("team", true, { SUPABASE_AUTH_URL: `http://127.0.0.1:${(between.address() as AddressInfo).port}`, SUPABASE_SERVICE_KEY: key });
  await app.start();
  await until("the setup code", () => app.code());
});
after(() => {
  rpc.close();
  between.close();
  for (const one of [app, open]) one?.clean();
  try {
    docker("rm", "--force", "--volumes", `${id}-auth`, `${id}-open`, `${id}-db`);
  } finally {
    docker("network", "rm", id);
  }
});

// The server forgets wrong tries after an hour.
beforeEach(() => app.wait(HOUR + 1));

// ---------- people ----------

const ada = { name: "ada@example.com", password: "correct horse battery" }, bob = { name: "bob@example.com", password: "quiet purple mountain" };
let admin: Headers = {}, viewer: Headers = {};
const post = (path: string, body: object, headers: Headers) => app.ask(`POST /api/${path}`, body, headers);
const people = async () => (await app.ask("GET /api/team", {}, admin)).body.people as { id: string; email: string; role: string | null; isPending: boolean; isYou: boolean }[];
const person = async (email: string) => (await people()).find((one) => one.email === email)!;
const session = async (who: typeof ada) => {
  const reply = await signInTo(app, who);
  assert.equal(reply.code, 200, reply.body.error);
  return cookies(reply);
};

test("the code in the log makes the first admin, and nobody else gets in that way", async () => {
  assert.deepEqual((await app.ask("GET /api/account")).body, { exists: false, team: true });
  assert.equal((await signInTo(app, ada)).code, 409);
  assert.equal((await post("account/sign-up", { ...ada, code: "0000" }, {})).code, 403);
  assert.equal((await post("account/sign-up", { ...ada, name: "Ada", code: app.code() }, {})).code, 400);
  // Three at the same moment, and the code is good for one.
  const all = await Promise.all([1, 2, 3].map(() => post("account/sign-up", { name: " Ada@Example.com ", password: ada.password, code: app.code() }, {})));
  assert.deepEqual(all.map(({ code }) => code).sort(), [200, 409, 409], all.map(({ body }) => body.error).join());
  const first = all.find(({ code }) => code === 200)!;
  admin = cookies(first);
  assert.deepEqual((await app.ask("GET /api/account", {}, admin)).body, { exists: true, team: true, name: ada.name, role: "admin" });
  assert.equal((await post("account/sign-up", { ...bob, code: app.code() }, {})).code, 409);
  assert.deepEqual((await people()).map(({ email, role, isPending, isYou }) => ({ email, role, isPending, isYou })),
    [{ email: ada.name, role: "admin", isPending: false, isYou: true }]);
});

test("Supabase keeps the people, so a server that starts again knows them and prints no code", async () => {
  await app.stop();
  await app.start();
  assert.deepEqual((await app.ask("GET /api/account")).body, { exists: true, team: true });
  assert.equal(app.code(), undefined);
  assert.equal((await signInTo(app, { ...ada, password: "wrong" })).body.error, (await signInTo(app, { ...ada, name: "no@example.com" })).body.error);
  admin = await session(ada);
});

test("an invitation works once, and only with a good password", async () => {
  const { token } = (await post("team/invite", { email: bob.name, role: "viewer" }, admin)).body;
  assert.match(token, /^invite\.\w+$/);
  assert.deepEqual([(await person(bob.name)).role, (await person(bob.name)).isPending], ["viewer", true]);
  assert.equal((await signInTo(app, bob)).code, 403, "no password yet");
  const join = (over: object = {}) => post("account/join", { token, password: bob.password, ...over }, {});
  assert.equal((await join({ password: "short" })).code, 400);
  assert.match((await join({ password: "a very long password ".repeat(4) })).body.error, /72/);
  assert.equal((await join({ token: `invite.${"0".repeat(56)}` })).code, 403);
  assert.equal((await join({ token: "../admin/users" })).code, 400);
  const joined = await join();
  assert.equal(joined.code, 200, joined.body.error);
  viewer = cookies(joined);
  assert.equal((await join({ password: "another good password" })).code, 403, "the link worked twice");
  assert.deepEqual((await app.ask("GET /api/account", {}, viewer)).body, { exists: true, team: true, name: bob.name, role: "viewer" });
  assert.equal((await post("team/invite", { email: bob.name, role: "admin" }, admin)).code, 409);
  assert.equal((await post("team/invite", { email: "carl@example.com", role: "owner" }, admin)).code, 400);
});

test("a viewer sees the treasury and changes nothing", async () => {
  assert.ok(await isIn(app, viewer));
  const may = ["POST /api/account/sign-out", "POST /api/account/password"];
  const open = ["POST /api/account/sign-up", "POST /api/account/sign-in", "POST /api/account/join", "POST /api/account/key"];
  const asks = app.routes.filter((route) => route.startsWith("POST ") && !may.includes(route) && !open.includes(route));
  assert.ok(asks.length > 10);
  for (const route of [...asks, "GET /api/team"]) {
    const reply = await app.ask(route, {}, viewer);
    assert.equal(reply.code, 403, route);
    assert.match(reply.body.error, /Ask an admin/, route);
  }
});

test("someone whom no admin let in has no access, whatever they wrote about themselves", async () => {
  await inSupabase("POST", "/admin/users", { email: "eve@example.com", password: ada.password, email_confirm: true, user_metadata: { tyche: "admin", role: "admin" } });
  const reply = await signInTo(app, { ...ada, name: "eve@example.com" });
  assert.deepEqual([reply.code, reply.headers["set-cookie"]], [403, undefined]);
  const { id: hers, role } = await person("eve@example.com");
  assert.equal(role, null);
  assert.equal((await post("team/link", { id: hers }, admin)).code, 409);
});

test("nobody changes their own access, and an id is only an id", async () => {
  const { id: own } = await person(ada.name);
  for (const path of ["team/role", "team/remove", "team/link"]) {
    assert.equal((await post(path, { id: own, role: "viewer" }, admin)).code, 409, path);
    for (const id of [undefined, "", "../users", `${own}/factors`, own.toUpperCase(), [own]]) assert.equal((await post(path, { id, role: "viewer" }, admin)).code, 400, `${path} ${id}`);
  }
});

test("a new role ends the sessions with the old one", async () => {
  const { id: his } = await person(bob.name);
  assert.equal((await post("team/role", { id: his, role: "admin" }, admin)).code, 200);
  assert.ok(!(await isIn(app, viewer)));
  const promoted = await session(bob);
  assert.equal((await app.ask("GET /api/team", {}, promoted)).code, 200);
  assert.equal((await post("team/role", { id: his, role: "viewer" }, admin)).code, 200);
  assert.ok(!(await isIn(app, promoted)));
  viewer = await session(bob);
});

test("a new password ends that person's other sessions and nobody else's", async () => {
  const other = await session(bob), next = "seven green bottles";
  assert.equal((await post("account/password", { password: "wrong", next }, viewer)).code, 403);
  const changed = await post("account/password", { password: bob.password, next }, viewer);
  assert.equal(changed.code, 200, changed.body.error);
  assert.deepEqual([await isIn(app, viewer), await isIn(app, other), await isIn(app, cookies(changed)), await isIn(app, admin)], [false, false, true, true]);
  assert.equal((await signInTo(app, bob)).code, 403);

  // Forgotten: an admin hands over a link, and the newest one counts.
  const { id: his } = await person(bob.name), link = async () => (await post("team/link", { id: his }, admin)).body.token as string;
  const old = await link(), token = await link();
  assert.match(token, /^recovery\./);
  assert.equal((await post("account/join", { token: old, password: bob.password }, {})).code, 403);
  viewer = cookies(await post("account/join", { token, password: bob.password }, {}));
  assert.ok(await isIn(app, viewer));
  assert.ok(!(await isIn(app, cookies(changed))));
});

test("someone shut out in Supabase itself is out within a minute", async () => {
  const { id: his } = await person(bob.name);
  await inSupabase("PUT", `/admin/users/${his}`, { ban_duration: "24h" });
  await app.wait(MINUTE + 1);
  assert.ok(!(await isIn(app, viewer)));
  assert.equal((await signInTo(app, bob)).code, 403);
  await inSupabase("PUT", `/admin/users/${his}`, { ban_duration: "none" });
  viewer = await session(bob);
  await inSupabase("PUT", `/admin/users/${his}`, { app_metadata: { tyche: null } });
  await app.wait(MINUTE + 1);
  assert.ok(!(await isIn(app, viewer)));
  assert.equal((await post("team/role", { id: his, role: "viewer" }, admin)).code, 200);
  viewer = await session(bob);
});

test("while Supabase is away, sessions last five minutes and the owner's key still opens the server", async () => {
  assert.ok(await isIn(app, viewer));
  docker("stop", "--time", "1", `${id}-auth`);
  assert.equal((await signInTo(app, bob)).code, 503);
  await app.wait(MINUTE + 1);
  assert.ok(await isIn(app, viewer));
  await app.wait(5 * MINUTE);
  assert.equal((await app.ask("GET /api/state", {}, viewer)).code, 503);
  const byKey = await withKey(app, owner);
  assert.equal(byKey.code, 200);
  assert.ok(await isIn(app, cookies(byKey)));
  assert.equal((await post("account/password", { password: ada.password, next: ada.password }, cookies(byKey))).code, 409);
  docker("start", `${id}-auth`);
  await isUp();
  assert.ok(await isIn(app, viewer), "the session is good again");
});

test("removing someone ends their session at once and for good", async () => {
  const { id: his } = await person(bob.name);
  assert.equal((await post("team/remove", { id: his }, admin)).code, 200);
  const { who, did, id: whom } = app.activity().at(-1);
  assert.deepEqual([who, did, whom], [(await person(ada.name)).id, "/api/team/remove", his]);
  assert.ok(!JSON.stringify(app.activity()).includes("@"), "someone's email address was written down");
  assert.ok(!(await isIn(app, viewer)));
  assert.equal((await signInTo(app, bob)).code, 403);
  assert.equal(await person(bob.name), undefined);
});

test("two admins can't shut each other out at the same moment", async () => {
  const { token } = (await post("team/invite", { email: "dora@example.com", role: "admin" }, admin)).body;
  const second = cookies(await post("account/join", { token, password: bob.password }, {}));
  const [mine, hers] = [(await person(ada.name)).id, (await person("dora@example.com")).id];
  const [a, b] = await Promise.all([post("team/role", { id: hers, role: "viewer" }, admin), post("team/role", { id: mine, role: "viewer" }, second)]);
  assert.deepEqual([a.code, b.code].sort(), [200, 401]);
  if (b.code === 200) admin = second;
  const left = (await people()).filter((one) => one.role === "admin");
  assert.equal(left.length, 1);
  const lost = (await people()).find((one) => one.role === "viewer")!;
  if (lost.email === ada.name) {
    await post("team/role", { id: mine, role: "admin" }, admin);
    admin = await session(ada);
  }
  assert.equal((await post("team/remove", { id: hers }, admin)).code, 200);
});

test("a sign in that was under way when the password or the role changed opens nothing", async () => {
  const { token } = (await post("team/invite", { email: "finn@example.com", role: "admin" }, admin)).body;
  let finn = { name: "finn@example.com", password: "first good password" }, known = cookies(await post("account/join", { token, password: finn.password }, {}), KNOWN);
  const { id: his } = await person(finn.name);
  let late = 0;
  for (let round = 0; round < 6; round++) {
    const isRole = round % 2 === 1, next = `password of round ${round}`;
    const link = isRole ? "" : (await post("team/link", { id: his }, admin)).body.token;
    const old = signInTo(app, finn, known);
    await new Promise((done) => setTimeout(done, 15 * round));
    if (isRole) assert.equal((await post("team/role", { id: his, role: round % 4 === 1 ? "viewer" : "admin" }, admin)).code, 200);
    else {
      const joined = await post("account/join", { token: link, password: next }, {});
      assert.equal(joined.code, 200, joined.body.error);
      finn = { ...finn, password: next };
      known = cookies(joined, KNOWN);
    }
    const reply = await old;
    if (reply.code === 200) assert.ok(!(await isIn(app, cookies(reply))), `round ${round}: the old session is still good`);
    else late++;
    await app.wait(HOUR + 1);
  }
  assert.ok(late, "no sign in was under way");
  await post("team/remove", { id: his }, admin);
});

test("sessions end also when Supabase's answer to the change is lost", async () => {
  const { token } = (await post("team/invite", { email: "gina@example.com", role: "admin" }, admin)).body;
  const gina = { name: "gina@example.com", password: bob.password }, hers = cookies(await post("account/join", { token, password: gina.password }, {}));
  const byKey = cookies(await withKey(app, owner)), { id: her } = await person(gina.name);
  loses = "PUT /admin/users/";
  assert.equal((await post("team/role", { id: her, role: "viewer" }, admin)).code, 503);
  assert.ok(!(await isIn(app, hers)));
  loses = "";
  const again = await session(gina);
  loses = "PUT /admin/users/";
  assert.equal((await post("account/password", { password: gina.password, next: "another good password" }, again)).code, 503);
  loses = "";
  assert.ok(!(await isIn(app, again)));
  assert.ok(await isIn(app, byKey), "someone else's session ended too");
  await post("team/remove", { id: her }, admin);
});

test("one's own password buys no more guesses at someone else's, and nobody is in the way of the others", async () => {
  const { token } = (await post("team/invite", { email: "hugo@example.com", role: "viewer" }, admin)).body;
  const hugo = { name: "hugo@example.com", password: bob.password };
  let his = cookies(await post("account/join", { token, password: hugo.password }, {}));
  const known = cookies(await signInTo(app, ada), KNOWN);
  const replies = await Promise.all([signInTo(app, hugo, his), signInTo(app, ada, known), signInTo(app, hugo, his)]);
  assert.equal(replies[1].code, 200, replies[1].body.error);
  his = cookies(replies.find(({ code }, i) => i !== 1 && code === 200)!);
  // From a browser that knows his password, and from one that says it knows nobody's.
  for (const isKnown of [true, false]) {
    let tries = 0;
    for (; tries < 12; tries++) {
      if ((await signInTo(app, { ...ada, password: `guess number ${tries}` }, isKnown ? his : {})).code === 429) break;
      if (tries % 3 === 2) his = cookies(await signInTo(app, hugo, isKnown ? his : {}));
    }
    assert.equal(tries, 5);
    assert.equal((await signInTo(app, ada, known)).code, 200, "the admin's own browser waits too");
    await app.wait(HOUR + 1);
  }
  await post("team/remove", { id: (await person(hugo.name)).id }, admin);
});

test("how long a refusal takes does not tell whether someone has an account", async () => {
  // Supabase needs about 100 ms for a password and 10 for an email that nobody has. Neither may show.
  for (const name of [ada.name, "nobody@example.com"]) {
    const from = performance.now();
    assert.equal((await signInTo(app, { name, password: "not the password" })).code, 403);
    const took = performance.now() - from;
    assert.ok(took > 490, `${name}: ${took} ms`);
  }
});

test("made-up links are slowed down like wrong passwords", async () => {
  const join = () => post("account/join", { token: `invite.${randomBytes(28).toString("hex")}`, password: bob.password }, {});
  for (let i = 0; i < 5; i++) assert.equal((await join()).code, 403);
  assert.equal((await join()).code, 429);
  assert.equal((await signInTo(app, ada)).code, 200, "passwords have a count of their own");
});

test("no invitations while strangers can sign up in Supabase, because they could take one", async () => {
  const port = await freePort();
  startAuth(`${id}-open`, port, { GOTRUE_DISABLE_SIGNUP: "false" });
  await until("the open Supabase Auth", async () => (await fetch(`http://127.0.0.1:${port}/health`)).ok);
  open = new App("open", true, { SUPABASE_AUTH_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_KEY: key });
  await open.start();
  const reply = await open.ask("POST /api/team/invite", { email: "ivy@example.com", role: "viewer" }, cookies(await signInTo(open, ada)));
  assert.deepEqual([reply.code, /sign-ups/i.test(reply.body.error)], [409, true]);
  assert.equal(await person("ivy@example.com"), undefined);
});

test("an admin is found among more than a thousand people", async () => {
  // Supabase can't read a person without these.
  const texts = ["confirmation_token", "recovery_token", "email_change_token_new", "email_change"];
  sql(`insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, ${texts}) select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', 'many' || n || '@example.com', now(), now(), ${texts.map(() => "''")} from generate_series(1, 1100) n`);
  await app.stop();
  await app.start();
  assert.deepEqual((await app.ask("GET /api/account")).body, { exists: true, team: true });
  admin = await session(ada);
  assert.equal((await people()).length, 1102);
  sql("delete from auth.users where email like 'many%'");
});

test("guessing is slowed down as with one account, and the service key is never said", async () => {
  const known = cookies(await signInTo(app, ada), KNOWN);
  for (let i = 0; i < 5; i++) assert.equal((await signInTo(app, { ...ada, password: `guess number ${i}` })).code, 403);
  assert.equal((await signInTo(app, ada)).code, 429);
  assert.equal((await signInTo(app, ada, known)).code, 200);
  assert.ok(!app.said.includes(key) && !app.said.includes(ada.password));
});
