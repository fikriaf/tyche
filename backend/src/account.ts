// Who may use this server: one account, its sessions, and what slows down guessing. A session shows the treasury
// and passes on requests. It moves no money: that takes the owner's signature, which the contract checks.
import { createHmac, hash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { config } from "./config.ts";
import { BadRequest, caller, isOwnHost } from "./guard.ts";
import { fromHex, keyHash, signedIn, toHex } from "./treasury.ts";

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const IDLE = DAY, LONGEST = 7 * DAY;

const random = (length: number) => randomBytes(length).toString("hex");
const sha = (text: string) => hash("sha256", text);
const mac = (key: string, text: string) => createHmac("sha256", key).update(text).digest("hex");
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));

// ---------- the account, in a file of its own so that deleting it resets the password and nothing else ----------

interface Account {
  name: string;
  salt: string;
  password: string;
  /** Signs the marks of browsers that knew the password. */
  marks: string;
}
const file = resolve(import.meta.dirname, `../../.local/${config.network}-account.json`);
let account: Account | undefined = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;

/** Whoever reads the server's log may sign up, so that a stranger can't come first. */
export let setupCode = account ? undefined : random(10).match(/.{4}/g)!.join("-");

const derive = promisify<string, string, number, ScryptOptions, Buffer>(scrypt);
/** Slow on purpose: every guess costs this much too. One of OWASP's settings for scrypt, with 64 MB. */
const slow = async (password: string, salt: string) =>
  (await derive(password.normalize("NFKC"), salt, 32, { N: 2 ** 16, r: 8, p: 2, maxmem: 2 ** 27 })).toString("hex");
const plain = (name: unknown) => String(name).normalize("NFKC").trim().toLowerCase();

function newPassword(password: unknown): string {
  if (typeof password === "string" && password.length >= 12 && password.length <= 256) return password;
  throw new BadRequest("Use a password of 12 to 256 characters.");
}
async function newAccount(name: string, password: string): Promise<Account> {
  const salt = random(16);
  return { name, salt, password: await slow(password, salt), marks: random(32) };
}
function keep(next: Account) {
  writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  account = next;
}

// ---------- sessions, only in memory and only as hashes ----------

/** `owner` is the hash of the key that opened it. */
const sessions = new Map<string, { from: number; seen: number; owner?: string }>();
const isOver = ({ from, seen }: { from: number; seen: number }) => Date.now() > Math.min(from + LONGEST, seen + IDLE);

/** Cookies don't tell ports apart, so the name does. Else two servers on this computer would sign each other out. */
const cookieName = (req: IncomingMessage) => `tyche${req.headers.host?.match(/:(\d+)$/)?.[1] ?? ""}`;
const readCookie = (req: IncomingMessage, name: string) =>
  req.headers.cookie?.split(/; */).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
function setCookie(req: IncomingMessage, res: ServerResponse, name: string, value: string, ms: number) {
  // The browser itself says whether the page came over https. On http://127.0.0.1 some refuse a Secure cookie.
  const secure = req.headers.origin?.startsWith("https:") ? "; Secure" : "";
  res.appendHeader("set-cookie", `${name}=${value}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${ms / 1000}${secure}`);
}
const sessionOf = (req: IncomingMessage) => sha(readCookie(req, cookieName(req)));

export function hasSession(req: IncomingMessage): boolean {
  const session = sessions.get(sessionOf(req));
  if (!session || isOver(session)) return false;
  // The dashboard asks every 2 seconds, and says so when nobody has touched it for a while.
  if (!/[?&]idle$/.test(req.url!)) session.seen = Date.now();
  return true;
}
/** Ends every session that another owner's key opened: that key is no longer the owner's. */
export function keepSessionsOf(owner: string) {
  for (const [id, session] of sessions) if (session.owner && session.owner !== owner) sessions.delete(id);
}
function open(req: IncomingMessage, res: ServerResponse, owner?: string) {
  sessions.delete(sessionOf(req));
  for (const [id, session] of sessions) if (isOver(session)) sessions.delete(id);
  const token = random(32);
  sessions.set(sha(token), { from: Date.now(), seen: Date.now(), owner });
  setCookie(req, res, cookieName(req), token, LONGEST);
}

// ---------- guessing ----------

const FREE = 5, PAUSE = MINUTE, FORGET = 60 * MINUTE;
/** Wrong passwords, by known browser or else by address. */
const wrong = new Map<string, { count: number; at: number }>();
const busy = new Set<boolean>();

/** A browser that knew the password once has its own count, so that a stranger's guesses don't keep the owner out. */
function knownBrowser(req: IncomingMessage) {
  const [id, proof = ""] = readCookie(req, `${cookieName(req)}-known`).split(".");
  return account && same(proof, mac(account.marks, id)) ? id : undefined;
}
function remember(req: IncomingMessage, res: ServerResponse) {
  const id = random(16);
  setCookie(req, res, `${cookieName(req)}-known`, `${id}.${mac(account!.marks, id)}`, 365 * DAY);
}

async function check(req: IncomingMessage, name: string, password: unknown) {
  if (!account) throw new BadRequest("This server has no account yet. Sign up on its dashboard.", 409);
  const known = knownBrowser(req);
  const who = known ?? caller(req, Boolean(config.domain));
  for (const [one, { at }] of wrong) if (Date.now() - at > FORGET) wrong.delete(one);
  const { count, at } = wrong.get(who) ?? { count: 0, at: 0 };
  const wait = count < FREE ? 0 : at + PAUSE - Date.now();
  if (wait > 0) throw new BadRequest(`Too many wrong tries. Wait ${Math.ceil(wait / 1000)} seconds, then try again.`, 429);
  // One at a time for strangers and one for known browsers: more would fill the memory and get around the count.
  if (busy.has(Boolean(known))) throw new BadRequest("Someone else is signing in at this moment. Try again.", 429);
  busy.add(Boolean(known));
  try {
    wrong.set(who, { count: count + 1, at: Date.now() });
    // Always both, so that a wrong name takes as long as a wrong password.
    const isPassword = same(await slow(String(password), account.salt), account.password);
    if (!same(plain(name), plain(account.name)) || !isPassword) throw new BadRequest("Wrong name or password.", 403);
    wrong.delete(who);
  } finally {
    busy.delete(Boolean(known));
  }
}

// ---------- the owner's key, for the signer app and for scripts ----------

const secret = random(32);
const used = new Set<string>();
/** Nothing to keep, so that nobody can push out someone else's challenge by asking for many. */
function newChallenge() {
  const text = `${Date.now() + MINUTE}.${random(16)}`;
  return `${text}.${mac(secret, text)}`;
}
function isOpen(challenge: string) {
  const [until, nonce, proof = ""] = challenge.split(".");
  return same(proof, mac(secret, `${until}.${nonce}`)) && Date.now() <= Number(until) && !used.has(challenge);
}

// ---------- routes ----------

/** What a person without a session may ask. Everything else in the API needs one. */
export const OPEN = [
  "GET /api/account", "POST /api/account/sign-up", "POST /api/account/sign-in", "GET /api/account/challenge", "POST /api/account/key",
];

export const accountRoutes = (isOwner: (key: string) => Promise<boolean>) => ({
  async "GET /api/account"(_body: unknown, req: IncomingMessage) {
    return { exists: Boolean(account), ...(hasSession(req) && { name: account?.name }) };
  },
  async "POST /api/account/sign-up"(body: any, req: IncomingMessage, res: ServerResponse) {
    const taken = () => {
      if (!setupCode) throw new BadRequest("This server already has an account. Sign in instead.", 409);
    };
    taken();
    if (!same(String(body.code).toLowerCase().replace(/[^0-9a-f]/g, ""), setupCode!.replaceAll("-", "")))
      throw new BadRequest("This is not the setup code. The newest one is in the server's log.", 403);
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 64) throw new BadRequest("Use a name of 1 to 64 characters.");
    const next = await newAccount(name, newPassword(body.password));
    taken(); // while this one was busy
    keep(next);
    setupCode = undefined;
    open(req, res);
    remember(req, res);
    return {};
  },
  async "POST /api/account/sign-in"(body: any, req: IncomingMessage, res: ServerResponse) {
    await check(req, body.name, body.password);
    open(req, res);
    remember(req, res);
    return {};
  },
  async "POST /api/account/password"(body: any, req: IncomingMessage, res: ServerResponse) {
    const next = newPassword(body.next);
    await check(req, account?.name ?? "", body.password);
    keep(await newAccount(account!.name, next));
    sessions.clear();
    open(req, res);
    remember(req, res);
    return {};
  },
  async "POST /api/account/sign-out"(_body: unknown, req: IncomingMessage, res: ServerResponse) {
    sessions.delete(sessionOf(req));
    setCookie(req, res, cookieName(req), "", 0);
    return {};
  },
  async "GET /api/account/challenge"() {
    return { challenge: newChallenge() };
  },
  async "POST /api/account/key"(body: any, req: IncomingMessage, res: ServerResponse) {
    const challenge = String(body.challenge), { localAddress: address, localPort: port } = req.socket;
    if (!isOwnHost(req.headers.host, config.domain ?? config.host, { address, port }))
      throw new BadRequest("A key opens this server only at its own address, or at the one in HOST or DOMAIN.", 403);
    if (!isOpen(challenge) || !signedIn(body, req.headers.host!) || !(await isOwner(body.key)) || used.has(challenge))
      throw new BadRequest("This key did not open the server. Its treasury has another owner key, or there is none yet.", 403);
    used.add(challenge);
    setTimeout(() => used.delete(challenge), MINUTE).unref();
    open(req, res, toHex(keyHash(fromHex(body.key))));
    return {};
  },
});
