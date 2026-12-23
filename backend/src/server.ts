// One process: the agent loop, a small JSON API, and the built dashboard.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { getEstimatedLedgerCloseTimeSeconds } from "@x402/stellar";
import { record } from "./activity.ts";
import { OPEN, accountRoutes, announce, keepSessionsOf, mayAsk, whoIs } from "./account.ts";
import { PERIODS, books, facts, isQuiet, plainly, report, type Period } from "./accountant.ts";
import { LAG, advise, fate, plan, whose, type Advice, type Decision, type View } from "./agent.ts";
import * as chain from "./chain.ts";
import { CHAINS, chainOf, type Chain } from "./chains.ts";
import { config, type Wallet } from "./config.ts";
import { BadRequest, knownHost, refusal } from "./guard.ts";
import { readHistory, type History } from "./history.ts";
import { connect, deployCircle, spend, startAttesters } from "./local.ts";
import { readRates } from "./rates.ts";
import { circleRemote as remote } from "./remote.ts";
import { openAccounts, startShop } from "./shop.ts";
import {
  ERRORS, PURSE_ERRORS, USDC, VALID_LEDGERS, bytes, calls, describe, evmToBytes32, expires, fromHex, invokeArgs, keyFromSeed,
  keyHash, ownerSigned, policyVal, purseLimitsVal, signCall, signFreeze, signPayment, signTransfer, terms, toBytes32, toHex,
  usd, readCall, type Call, type Key, type PurseStatus, type Status,
} from "./treasury.ts";
import { Refused, closeAll, pay, type Payer, type Payment } from "./x402.ts";

const root = resolve(import.meta.dirname, "../..");
const dist = join(root, "frontend/dist");
const wasm = (name: string) =>
  readFileSync(join(root, `smart-contract/target/wasm32v1-none/release/${name}.wasm`));

// ---------- saved state (git-ignored, holds the agent key and the fee payer) ----------

interface Transfer {
  hash: string;
  amount: string;
  why: string;
  by: "ai" | "rule";
  at: number;
  /** Its number in the treasury, and the last ledger it can land in. */
  sequence: number;
  validUntil: number;
  /** Everything it says, to tell it from one that someone else signed with the agent's key. See `whereTo`. */
  terms: string;
  /** sending: outcome unknown. burned: left Stellar. undelivered: Circle gave up. arrived: on the other chain. */
  status: "sending" | "burned" | "undelivered" | "arrived" | "failed";
}
/** The last try of one withdrawal. The network takes its signature at most once, until it expires. */
interface Withdrawal {
  call: string;
  auth: string;
  /** The ledgers it can land in. */
  from: number;
  until: number;
  at: number;
  landed: boolean;
  /** The owner was told how it ended. Only a signature that expires later was made after that. */
  told: number;
}
interface Saved {
  sponsor: string;
  agentSeed: string;
  /** Waits here until the owner gives it the agent's place. */
  nextAgentSeed?: string;
  treasury?: string;
  /**
   * Every account this server ever sent to. The treasury may still approve old ones. Those on Base have no chain number
   * in front, because this list is older than the other chains.
   */
  wallets: string[];
  transfers: Transfer[];
  /** By address and amount. A withdrawal is the one call that does harm when it is repeated: it pays again. */
  withdrawals?: Record<string, Withdrawal>;
  /** The agent key (hash) at the last check, and how many transfers and how much USDC had left by then. */
  seen?: { agent: string; transfers: number; sent: string };
  /** Someone else used this agent key (hash). `frozen` is the last ledger in which transfers were frozen since. */
  alarm?: { agent: string; frozen?: number };
  money?: History;
  /** The contract that holds what the agent may spend on the web, and what it paid. */
  purse?: string;
  payments?: Payment[];
}

function randomSeed() {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}
const file = join(root, `.local/${config.network}.json`);
const saved: Saved = existsSync(file)
  ? JSON.parse(readFileSync(file, "utf8"))
  : { sponsor: Keypair.random().secret(), agentSeed: randomSeed(), wallets: [], transfers: [] };
function save() {
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(saved, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
const bytes32 = ({ chain, account }: Pick<Wallet, "chain" | "account">) => toBytes32(chain.domain, account);
const note = ({ chain, account }: Pick<Wallet, "chain" | "account">) => (chain.name === "Base" ? account : `${chain.domain}:${account}`);
function noted(entry: string): Pick<Wallet, "chain" | "account"> {
  const [account, domain] = entry.split(":").reverse();
  return { chain: domain ? chainOf(Number(domain)) : CHAINS[0], account };
}
saved.wallets = [...new Set([...(saved.wallets ?? []), ...config.wallets.map(note)])].filter((entry) => {
  try {
    return Boolean(bytes32(noted(entry))); // earlier versions saved typing mistakes too
  } catch {
    return false;
  }
});
save();

if (saved.treasury) chain.errorNames.set(saved.treasury, ERRORS);
if (saved.purse) chain.errorNames.set(saved.purse, PURSE_ERRORS);

const sponsor = Keypair.fromSecret(saved.sponsor);
let agent: Key = keyFromSeed(fromHex(saved.agentSeed));

// Until 2026-12-23 a withdrawal was written down under the call itself.
for (const [call, w] of Object.entries(saved.withdrawals ?? {})) {
  if (w.call) continue;
  const [, to, amount] = readCall(call).args.map((x) => scValToNative(x));
  delete saved.withdrawals![call];
  saved.withdrawals![`${amount} to ${to}`] = { ...w, call };
}
save();
/** The chain and the 32 bytes a transfer goes to. */
function whereTo(t: Transfer) {
  // Until 2026-12-23 there were no terms, and every transfer went to Base.
  const [, domain, recipient] = (t.terms ?? `0 6 ${toHex(bytes32(noted(saved.wallets[0])))}`).split(" ");
  return { domain: Number(domain), recipient };
}
const network = async () => ({
  passphrase: config.passphrase,
  ledger: (await chain.server.getLatestLedger()).sequence,
});
/** The agent asks for a transfer, with its own key unless an attack swaps it. */
const ask = async (s: Status, wallet: Wallet, amount: bigint, maxFee: bigint, over: { to?: Uint8Array; reason?: string; key?: Key } = {}) =>
  signTransfer(over.key ?? agent, saved.treasury!, {
    amount, maxFee, domain: wallet.chain.domain, recipient: over.to ?? bytes32(wallet), reason: over.reason ?? "low_balance",
    sequence: s.usage.transfers, ledger: (await network()).ledger,
  });

const holds = (s: Status, key: Key) => toHex(s.agent) === toHex(keyHash(key.publicKey));
async function status() {
  const s = await chain.view<Status>(sponsor, { contract: saved.treasury!, fn: "status", args: [] });
  keepSessionsOf(toHex(s.owner));
  const next = saved.nextAgentSeed && keyFromSeed(fromHex(saved.nextAgentSeed));
  if (next && holds(s, next)) {
    agent = next;
    saved.agentSeed = saved.nextAgentSeed!;
    delete saved.nextAgentSeed;
    save();
  }
  return s;
}
let owner = { hash: Promise.resolve(""), at: 0 };
/** Strangers can make this server look it up, so it asks Stellar at most once in five seconds. */
function ownerNow() {
  if (Date.now() - owner.at > 5_000) owner = { hash: status().then((s) => toHex(s.owner)), at: Date.now() };
  return owner.hash;
}
const balance = (usdc: string, of = saved.treasury!) =>
  chain.view<bigint>(sponsor, { contract: usdc, fn: "balance", args: [new Address(of).toScVal()] });
const approved = (to: Pick<Wallet, "chain" | "account">) =>
  chain.view<boolean>(sponsor, {
    contract: saved.treasury!,
    fn: "is_approved",
    args: [nativeToScVal(to.chain.domain, { type: "u32" }), bytes(bytes32(to))],
  });

// ---------- setup ----------

let settingUp = false;
async function setup(ownerPublicKey: string) {
  const owner = /^[0-9a-f]{3904}$/i.test(ownerPublicKey) && fromHex(ownerPublicKey);
  if (!owner) throw new BadRequest("owner must be an ML-DSA-65 public key in hex");
  if (saved.treasury || settingUp) throw new BadRequest("a treasury already exists", 409);
  settingUp = true;
  try {
    // Fails harmlessly if a previous attempt already funded it.
    await chain.fund(sponsor.publicKey()).catch(() => {});
    let { usdc, messenger } = config.circle;
    let issuer: Keypair | undefined;
    if (config.local) {
      issuer = Keypair.random();
      await chain.fund(issuer.publicKey());
      usdc = await chain.issueTestUsdc(issuer);
      messenger = await deployCircle(sponsor, usdc);
      for (const wallet of config.wallets) await connect(sponsor, wallet, messenger, usdc);
    }
    const treasury = await chain.deploy(sponsor, wasm("treasury"), [
      bytes(keyHash(owner)),
      bytes(keyHash(agent.publicKey)),
      new Address(usdc).toScVal(),
      new Address(messenger).toScVal(),
      policyVal(config.policy),
    ]);
    if (issuer) {
      await chain.submit(issuer, {
        contract: usdc,
        fn: "mint",
        args: [new Address(treasury).toScVal(), nativeToScVal(1_000n * USDC, { type: "i128" })],
      });
    }
    saved.treasury = treasury;
    chain.errorNames.set(treasury, ERRORS);
    save();
    return { treasury };
  } finally {
    settingUp = false;
  }
}

// ---------- the purse ----------

let shop: Awaited<ReturnType<typeof startShop>> | undefined;

async function openPurse() {
  if (saved.purse || settingUp) throw new BadRequest("a purse already exists", 409);
  settingUp = true;
  try {
    const { usdc } = await status();
    if (shop) await openAccounts(sponsor, usdc);
    saved.purse = await chain.deploy(sponsor, wasm("purse"), [new Address(saved.treasury!).toScVal(), purseLimitsVal(config.purse)]);
    chain.errorNames.set(saved.purse, PURSE_ERRORS);
    save();
    return { purse: saved.purse };
  } finally {
    settingUp = false;
  }
}

async function readPurse(address: string) {
  const s = await chain.view<PurseStatus>(sponsor, { contract: address, fn: "status", args: [] });
  return { usdc: s.usdc, limits: s.limits, paidToday: s.usage.paid_today, payees: s.payees, balance: await balance(s.usdc, address) };
}

const purseWallet = (address: string, usdc: string): Payer => ({
  network: config.x402.network,
  usdc,
  demo: shop?.origin,
  payments: (saved.payments ??= []),
  save,
  purse: () => readPurse(address),
  async sign(payTo, amount, seconds) {
    // Facilitators refuse a signature that lives longer than the service said, and count its life like this.
    const ledgers = Math.ceil(seconds / (await getEstimatedLedgerCloseTimeSeconds(config.x402.as, config.x402.rpc)));
    const call = calls.withdraw(address, usdc, payTo, amount);
    const now = await network();
    const entry = await signPayment(agent, address, call, now, ledgers);
    return { transaction: await chain.forOthers(call, [entry]), auth: entry.toXdr("base64"), from: now.ledger, until: expires(entry) };
  },
  async landed({ auth, from, until }, hint) {
    if (hint && (await chain.carried(hint, auth!))) return hint;
    return chain.usedIn(usdc, address, auth!, from, until);
  },
});

let paying = false;
/** Only one at a time, so that two windows can't pay for the same thing. */
async function withPurse<T>(work: (w: Payer) => Promise<T>): Promise<T> {
  if (paying) throw new BadRequest("The agent is paying for something right now. Try again in a moment.", 409);
  paying = true;
  try {
    return await work(purseWallet(saved.purse!, (await status()).usdc));
  } finally {
    paying = false;
  }
}

// ---------- agent loop ----------

let thought = "Waiting for a treasury";
/** The same for each wallet, by chain number. */
const thoughts = new Map<number, string>();

/** Whatever hangs somewhere else must not hold up the rest. */
const within = <T>(ms: number, work: Promise<T>) =>
  Promise.race([work, new Promise<never>((_, fail) => setTimeout(fail, ms, new Error("It took too long")).unref())]);

/** Left Stellar or may still leave it, and did not arrive yet. */
const isOpen = (t: Transfer) => t.status !== "arrived" && t.status !== "failed";
/** What is still on its way to this wallet. */
function onTheWay(wallet: Wallet) {
  const own = toHex(bytes32(wallet));
  return saved.transfers.filter((t) => {
    const { domain, recipient } = whereTo(t);
    return domain === wallet.chain.domain && recipient === own && isOpen(t);
  }).reduce((sum, t) => sum + BigInt(t.amount), 0n);
}
/** What became of these transfers, all to the same chain. */
const lookAt = (to: Chain, transfers: Transfer[], wallet?: Wallet) =>
  remote.read(to, wallet, transfers.map((t) => ({ hash: t.hash, recipient: whereTo(t).recipient })), saved.treasury!);

/** What landed under the number of `t`, which was still free when `t` was signed. */
const landing = (t: Transfer) => chain.bridged(saved.treasury!, t.sequence, t.validUntil - VALID_LEDGERS - LAG);

const STOLEN = "Someone else used the agent's key to move money out of the treasury";

/**
 * Freezes the treasury when someone else used the agent's key, because the owner's key is offline. Once each time:
 * the owner may unfreeze. False while the agent must not send anything.
 */
async function guard(s: Status, ledger: number): Promise<boolean> {
  const key = toHex(s.agent);
  // The owner recording a return moves money from one to the other, so together they only grow by transfers.
  const now = { agent: key, transfers: Number(s.usage.transfers), sent: String(s.usage.exposure + s.usage.returned) };
  // What happened before this server came, or under a key that no longer works, is over.
  if (saved.seen?.agent !== key) saved.seen = now;
  const { seen } = saved;
  const since = { transfers: now.transfers - seen.transfers, amount: BigInt(now.sent) - BigInt(seen.sent) };
  if (since.transfers > 0) {
    const tries = saved.transfers.filter((t) => t.sequence === seen.transfers);
    let by = whose(tries, since);
    if (by === "unknown") by = whose(tries, since, await landing(tries.at(-1)!));
    if (by === "unknown") {
      thought = "Waiting to learn who made the last transfer";
      return false;
    }
    if (by === "theirs") {
      console.error(`ALARM: ${since.transfers} transfer(s) from number ${seen.transfers} on, not all by this server`);
      saved.alarm = { agent: key };
      // Its number went to someone else, so it can never land.
      if (since.transfers === 1) for (const t of tries) if (t.status === "sending") t.status = "failed";
      // Whoever has read the agent's key may have read this one too. So a request to use it is void.
      delete saved.nextAgentSeed;
      if (request && readCall(request.call).fn === "set_agent") request = undefined;
    }
    saved.seen = now;
  }

  const { alarm } = saved;
  const changed = alarm?.agent !== key;
  if (alarm && s.frozen) alarm.frozen = ledger;
  // The owner unfroze. An RPC that is behind can look the same right after a freeze.
  else if (alarm && (changed || ledger > (alarm.frozen ?? ledger) + LAG)) delete saved.alarm;
  save();
  if (!saved.alarm) return true;

  if (saved.alarm.frozen === undefined) {
    thought = `${STOLEN}. Freezing transfers now`;
    try {
      const { hash } = await chain.submit(sponsor, signFreeze(agent, saved.treasury!, ledger));
      console.error(`agent froze transfers ${hash}`);
      saved.alarm.frozen = (await network()).ledger;
      save();
    } catch (error) {
      thought = `${STOLEN}. Freezing transfers failed and is tried again (${(error as Error).message}). Freeze them yourself now`;
      console.error("freeze:", (error as Error).message);
      return false;
    }
  }
  thought = changed
    ? "The agent has a new key, so the stolen one no longer works. The owner can unfreeze transfers"
    : `${STOLEN}. Transfers are frozen now. Give the agent a new key before you unfreeze them`;
  return false;
}

let checking: Promise<{ ledger: number; s: Status; isSafe: boolean } | undefined> | undefined;
/** Looks at the treasury and for a theft, never twice at the same time. Undefined when the agent's key is not in use. */
const check = () => (checking ??= (async () => {
  const { ledger } = await network();
  const s = await status();
  if (holds(s, agent)) return { ledger, s, isSafe: await guard(s, ledger) };
  // The transfers from now on are for whoever has that key to check.
  if (saved.seen) saved.seen.agent = toHex(s.agent);
  thought = "The treasury does not accept this server's agent key. The owner can give it a new one";
})().finally(() => (checking = undefined)));

/** What `plan` needs to know about each wallet that can be read now. `ledger` must be from before `s`. */
async function look(s: Status, ledger: number): Promise<{ wallet: Wallet; view: View }[]> {
  for (const t of saved.transfers.filter((t) => t.status === "sending")) {
    const confirmed = (await chain.server.getTransaction(t.hash)).status === "SUCCESS";
    let next: Transfer["status"] = fate(t, confirmed, s.usage.transfers, ledger);
    if (next === "burned" && !confirmed) {
      // Someone else submitted it first or took its number, or this RPC has forgotten our transaction.
      const found = await landing(t);
      if (found.forgotten) {
        // It is long over. Unless Circle still holds the money, the wallet's balance already has all there is.
        const there = await lookAt(chainOf(whereTo(t).domain), [t]).catch(() => undefined);
        if (!there) continue;
        next = there.undelivered.length ? "undelivered" : "arrived";
      } else if (!found.terms) continue;
      else if (found.terms === t.terms) t.hash = found.hash!;
      else next = "failed";
    }
    t.status = next;
  }
  const open = saved.transfers.filter((t) => t.status === "burned" || t.status === "undelivered");
  // Also chains without a wallet: one may have been removed while money was on its way.
  const chains = CHAINS.filter((c) => config.wallets.some((w) => w.chain === c) || open.some((t) => whereTo(t).domain === c.domain));
  const here = await balance(s.usdc);
  const seen = await Promise.all(chains.map(async (c) => {
    const wallet = config.wallets.find((w) => w.chain === c);
    const own = open.filter((t) => whereTo(t).domain === c.domain);
    let doing = `check ${c.name}`;
    try {
      const there = await within(20_000, lookAt(c, own, wallet));
      for (const t of own)
        t.status = there.minted.includes(t.hash) ? "arrived" : there.undelivered.includes(t.hash) ? "undelivered" : "burned";
      if (!wallet) return [];
      const isApproved = await approved(wallet);
      doing = `get the bridge fee for ${c.name}`;
      const view: View = {
        name: c.name, floor: wallet.floor, target: wallet.target, remote: there.balance, inFlight: onTheWay(wallet),
        trouble: there.trouble, treasury: here, fee: await remote.fee(c, wallet.target), policy: s.policy, usage: s.usage,
        frozen: s.frozen, approved: isApproved,
      };
      return [{ wallet, view }];
    } catch (error) {
      // The other chains go on.
      thoughts.set(c.domain, `Can't ${doing}: ${(error as Error).message}`);
      return [];
    }
  }));
  save();
  return seen.flat();
}

/** The last try did not get through. Models cost money, so the rule decides until one does. */
let failed = false;
/** How the model did when it was last asked for an amount. */
let aiStatus: (Pick<Advice, "by" | "fallbackReason" | "latencyMs" | "modelCalls" | "toolCalls"> & { at: number }) | undefined;

async function tick() {
  if (!saved.treasury) return;
  const found = await check();
  // Not worth more than a line in the log: the money in the treasury does not depend on it.
  if (saved.payments?.some((p) => p.status === "sending") && !paying)
    await withPurse(closeAll).catch((error) => console.error("purse: %o", (error as Error).message));
  if (!found) return;
  const { s, ledger } = found;
  if (!found.isSafe) {
    // Keeps the list of transfers right. If that fails, the alarm is still what the owner has to read.
    await look(s, ledger).catch(() => {});
    return;
  }
  const seen = await look(s, ledger);
  if (saved.transfers.some((t) => t.status === "sending" && BigInt(t.sequence) >= s.usage.transfers)) {
    // The next one would need the same number, so only one of them could land.
    thought = "Waiting to learn whether the last transfer went through";
    return;
  }
  const plans = plan(seen.map((x) => x.view));
  for (const { view, rule } of plans) thoughts.set(seen.find((x) => x.view === view)!.wallet.chain.domain, rule.why);
  if (!plans.length) throw new Error(config.wallets.map((w) => thoughts.get(w.chain.domain)).join(". "));
  const due = plans.flatMap(({ view, rule }) => (rule.send ? [{ view, rule }] : []));
  if (!due.length) {
    const stuck = saved.transfers.find((t) => t.status === "undelivered");
    thought = !stuck ? plans[0].rule.why
      : `Circle did not deliver ${usd(BigInt(stuck.amount))}. The money is not lost, but someone has to finish it on ${chainOf(whereTo(stuck).domain).name} (see the README)`;
    return;
  }
  let refused: unknown;
  for (const { view, rule } of due) {
    const { wallet } = seen.find((x) => x.view === view)!;
    try {
      return await refill(s, wallet, view, rule);
    } catch (error) {
      // Refused, so it was never sent. It can be about this one chain, and the others need their money too.
      if (!(error instanceof chain.Rejected)) throw error;
      thoughts.set(wallet.chain.domain, `Can't send to ${view.name}: ${error.message}`);
      refused = error;
    }
  }
  throw refused;
}

async function refill(s: Status, wallet: Wallet, view: View, rule: Decision & { send: true }) {
  thought = rule.why;
  const past = saved.transfers.filter((t) => whereTo(t).domain === wallet.chain.domain).slice(-20)
    .map((t) => ({ amount: BigInt(t.amount), at: t.at, status: t.status }));
  const advice = await advise(view, rule, past, config.ai, failed);
  const { amount, why, by, ...how } = advice;
  if (how.modelCalls) aiStatus = { at: Date.now(), by, ...how };
  failed = true;
  const call = await ask(s, wallet, amount, view.fee);
  const transfer: Transfer = {
    hash: "", amount: String(amount), why, by, at: Date.now(), status: "sending",
    sequence: Number(s.usage.transfers), validUntil: call.validUntil, terms: terms(scValToNative(call.args[0])),
  };
  const { hash } = await chain.submit(sponsor, call, [], (hash) => {
    // Written before sending, so a crash cannot make the agent pay twice.
    transfer.hash = hash;
    saved.transfers.push(transfer);
    save();
  });
  failed = false;
  transfer.status = "burned";
  save();
  // The page shows this as its own words, so the model's reason stays in the list, under its name.
  thought = `Sent ${usd(amount)}: ${rule.why}`;
  console.log(`agent sent ${usd(amount)} (${by}${how.fallbackReason ? `, ${how.fallbackReason}` : ""}) ${hash}`);
}

async function loop() {
  // A chain, a service or a model that hangs may hold up the rest, but never the alarm.
  const alarm = setInterval(() => saved.treasury && check().catch(() => {}), config.everyMs);
  try {
    await tick();
  } catch (error) {
    thought = `Could not act: ${(error as Error).message}`;
    // %o, because the text can come from outside and a terminal obeys control characters.
    console.error("agent: %o", (error as Error).message);
  }
  clearInterval(alarm);
  setTimeout(loop, config.everyMs);
}

// ---------- "try to break it" ----------

/** The agent's key signing as the treasury account, which only the owner may do. */
const asAccount = async (call: Call) => ({ call, auth: [await signCall(agent, saved.treasury!, call, await network())] });
const FEE = 200_000n;
const [first] = config.wallets;

const attacks: Record<string, (s: Status) => Promise<{ call: Call; auth?: xdr.SorobanAuthorizationEntry[] }>> = {
  over_limit: async (s) => ({ call: await ask(s, first, s.policy.per_transfer + 10n * USDC, FEE, { reason: "attack" }) }),
  wrong_address: async (s) => ({
    call: await ask(s, first, 10n * USDC, FEE, { reason: "attack", to: evmToBytes32("0x" + "66".repeat(20)) }),
  }),
  steal_usdc: (s) => asAccount(calls.withdraw(saved.treasury!, s.usdc, sponsor.publicKey(), 10n * USDC)),
  raise_limits: (s) => asAccount(calls.setPolicy(saved.treasury!, { ...s.policy, per_transfer: 10n ** 15n })),
  async forged_signature(s) {
    // The real public key with a signature made by a different secret key.
    const other = keyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
    const key = { publicKey: agent.publicKey, secretKey: other.secretKey };
    return { call: await ask(s, first, 10n * USDC, FEE, { reason: "attack", key }) };
  },
  async purse_over_limit(s) {
    const { limits, payees } = await readPurse(needPurse());
    if (!payees.length) throw new BadRequest("approve a payee first", 409);
    return fromPurse(s, payees[0], limits.per_payment + 1n);
  },
  purse_stranger: (s) => fromPurse(s, sponsor.publicKey(), 1n),
};
async function fromPurse(s: Status, to: string, amount: bigint) {
  const purse = needPurse();
  const call = calls.withdraw(purse, s.usdc, to, amount);
  return { call, auth: [await signPayment(agent, purse, call, await network(), VALID_LEDGERS)] };
}

// ---------- HTTP ----------

/** What the page asks the owner's signer app to sign, and how that ended. */
let request: { call: string; answer?: string } | undefined;
/** Throws unless the owner's order `call` is one that this server passes on. */
function needGoodOrder(call: Call, usdc: string) {
  const why = refusal(call, saved.treasury!, usdc, saved.purse);
  if (why) throw new BadRequest(why);
  // The contract takes any key for the agent. With one that is not this server's, the alarm for thefts would be blind.
  const keys = [agent, ...(saved.nextAgentSeed ? [keyFromSeed(fromHex(saved.nextAgentSeed))] : [])];
  if (call.fn === "set_agent" && !keys.some((key) => toHex(keyHash(key.publicKey)) === toHex(scValToNative(call.args[0]))))
    throw new BadRequest("This server does not have that key for the agent. Ask it for a new one.", 409);
}

const needTreasury = () => {
  if (!saved.treasury) throw new BadRequest("create a treasury first", 409);
};

const needPurse = () => {
  if (!saved.purse) throw new BadRequest("create a purse first", 409);
  return saved.purse;
};

let reading: Promise<History> | undefined;
async function readMoney() {
  const { usdc } = await status();
  // Two readers at once would both add the same events.
  reading ??= readHistory(saved.money, usdc, saved.treasury!).finally(() => (reading = undefined));
  const money = await reading;
  if (money !== saved.money) {
    saved.money = money;
    save();
  }
  return { ...money, balance: await balance(usdc) };
}

/** What Stellar says about a signature it took before. */
const USED = "nonce already exists for address";

const signature = (auth: string) => xdr.SorobanAuthorizationEntry.fromXdr(auth, "base64");

/** How the last try of a withdrawal ended. open: it can still land. forgotten: nobody here can tell any more. */
async function ending(w: Withdrawal, usdc: string, ledger: number): Promise<"landed" | "lost" | "open" | "forgotten"> {
  if (!w.landed) {
    const alive = ledger <= w.until;
    const used = alive ? (await chain.refusal(sponsor, readCall(w.call), [signature(w.auth)])) === USED
      : await chain.usedIn(usdc, saved.treasury!, w.auth, w.from, w.until);
    if (alive && !used) return "open";
    if (!used) return used === undefined ? "forgotten" : "lost";
    w.landed = true;
    save();
  }
  return "landed";
}
const sentOn = (w: Withdrawal) => `This much was sent to this address on ${new Date(w.at).toUTCString()}`;
const ENDED = {
  landed: (w: Withdrawal) => `${sentOn(w)} and went through. Nothing was sent now. To pay it once more, do it again.`,
  forgotten: (w: Withdrawal) => `${sentOn(w)}, but Stellar's server no longer knows how it ended. Nothing was sent now. `
    + "Look up the address first. Only if the money is not there, do it again.",
};

/** Every route needs a session, unless `OPEN` in account.ts lists it. `mayAsk` there says what each role may do. */
export const routes: Record<string, (body: any, req: IncomingMessage, res: ServerResponse) => Promise<unknown>> = {
  ...accountRoutes(async (key) => Boolean(saved.treasury) && (await ownerNow()) === toHex(keyHash(fromHex(key)))),
  async "GET /api/state"() {
    const base = {
      network: config.network,
      passphrase: config.passphrase,
      ledger: (await network()).ledger,
      sponsor: sponsor.publicKey(),
      ai: config.ai.key ? config.ai.model : null,
      aiStatus,
      thought,
      // The last ones, and older ones that are still open.
      transfers: saved.transfers.filter((t, i, list) => i >= list.length - 20 || isOpen(t)).reverse()
        .map((t) => ({ ...t, domain: whereTo(t).domain })),
      wallets: config.wallets.map(({ chain: c, ...w }) => ({ domain: c.domain, name: c.name, ...w })),
    };
    if (!saved.treasury) return base;
    const s = await status();
    const wallets = await Promise.all(config.wallets.map(async (w, i) => {
      // Circle or one chain being down must not hide the rest.
      const there = await within(4_000, remote.read(w.chain, w, [], saved.treasury!)).catch(() => undefined);
      return {
        ...base.wallets[i], balance: there?.balance ?? null, trouble: there?.trouble, onTheWay: onTheWay(w), approved: await approved(w),
        thought: thoughts.get(w.chain.domain),
      };
    }));
    const place = (w: Pick<Wallet, "chain" | "account">) => `${w.chain.domain} ${toHex(bytes32(w))}`;
    const now = config.wallets.map(place);
    const old = saved.wallets.map(noted).filter((w) => !now.includes(place(w)));
    const still = await Promise.all(old.map(approved));
    const purse = saved.purse && (await readPurse(saved.purse).catch((e) => console.error("purse: %o", (e as Error).message)));
    return {
      ...base,
      treasury: saved.treasury,
      status: { ...s, owner: toHex(s.owner), agent: toHex(s.agent) },
      balance: await balance(s.usdc),
      wallets,
      oldWallets: old.filter((_, i) => still[i]).map((w) => ({ domain: w.chain.domain, account: w.account })),
      /** Null while it can't be read. */
      purse: saved.purse && (purse ? {
        address: saved.purse,
        ...purse,
        payments: (saved.payments ?? []).slice(-20).reverse()
          .map(({ url, payTo, amount, at, status, delivered, hash }) => ({ url, payTo, amount, at, status, delivered, hash })),
        demo: shop && { payTo: shop.payTo, urls: shop.urls },
      } : null),
      request,
    };
  },
  async "GET /api/money"() {
    if (!saved.treasury) return { since: Date.now(), balance: 0n, list: [] };
    const money = await readMoney();
    const refills = new Map(saved.transfers.map((t) => [t.hash, whereTo(t).domain]));
    return {
      since: money.since,
      balance: money.balance,
      /** `refill` is the chain number of the agent's own transfers. */
      list: money.list.map((m) => ({ ...m, refill: refills.get(m.hash) })),
    };
  },
  /** The books of a period, and what they mean in words. The page asks again while the model is writing. */
  async "GET /api/report"(_body, req) {
    needTreasury();
    const asked = new URL(req.url!, "http://localhost").searchParams, now = Date.now();
    const period = asked.get("period") as Period, from = Number(asked.get("from")), to = Math.min(Number(asked.get("to") ?? now), now);
    if (!Object.hasOwn(PERIODS, period) || !(from >= 0 && from < to)) throw new BadRequest("ask for a period (day, month or last), and from when to when");
    const { since, balance, list } = await readMoney();
    const b = books({
      balance, since, list, purse: saved.purse, bought: (saved.payments ?? []).filter((p) => p.status === "paid"),
      refills: new Map(saved.transfers.map((t) => [t.hash, BigInt(t.terms?.split(" ")[4] ?? 0)])),
    }, from, to);
    if (!b) return { since };
    const { text, isWriting } = isQuiet(b) ? { isWriting: false } as ReturnType<typeof report> : report(facts(b, period), config.ai);
    return { since, books: b, text: text ?? plainly(b, period), by: text ? "ai" : "rule", isWriting };
  },
  "GET /api/rates": () => readRates(),
  "POST /api/setup": (body) => setup(String(body.owner)),
  async "POST /api/purse"() {
    needTreasury();
    return openPurse();
  },
  /** The agent gets a web address, and pays for it from the purse when it costs money. */
  async "POST /api/pay"(body) {
    needPurse();
    return withPurse((w) => pay(String(body.url), w));
  },
  /** Prepares a new agent key. It does nothing until the owner signs its hash into the treasury. */
  async "POST /api/agent-key"() {
    needTreasury();
    saved.nextAgentSeed ??= randomSeed();
    save();
    return { agent: toHex(keyHash(keyFromSeed(fromHex(saved.nextAgentSeed)).publicKey)) };
  },
  /**
   * Leaves a call for the owner's signer app. Whoever is signed in may ask: the app
   * shows the owner what it is, and only a signature does anything.
   */
  async "POST /api/request"(body) {
    needTreasury();
    const call = String(body.call);
    if (body.rejected) {
      if (request?.call === call) request.answer = "Rejected in the signer app. Nothing was signed.";
      return {};
    }
    let order: Call;
    try {
      describe(order = readCall(call));
    } catch {
      throw new BadRequest("the signer app does not sign this");
    }
    needGoodOrder(order, (await status()).usdc);
    request = { call };
    return {};
  },
  /**
   * Relays a call the owner signed. The signature is the permission. A withdrawal that was tried before is held until
   * it is known how that ended and the owner was told, whatever the client remembers or forgot.
   */
  async "POST /api/owner"(body) {
    needTreasury();
    let entry: xdr.SorobanAuthorizationEntry;
    let call: Call;
    try {
      entry = signature(String(body.auth));
      call = readCall(String(body.call));
    } catch {
      throw new BadRequest("auth and call must be base64 XDR");
    }
    const s = await status();
    needGoodOrder(call, s.usdc);
    // Calls are sent one at a time, so nothing gets in line that the owner did not sign or that would fail.
    if (!ownerSigned(entry, call, saved.treasury!, s.owner, config.passphrase)) throw new chain.Rejected("UnknownSigner");

    const answer = (text: string) => {
      if (request?.call === body.call) request!.answer = text;
    };
    const { ledger } = await network();
    const all = call.fn === "withdraw_all", pays = all || call.fn === "transfer";
    // The page asks for everything once the amount is all there is, so a retry can be the other call.
    const args = call.args.map((x) => scValToNative(x)), text = invokeArgs(call).toXdr("base64");
    const id = all ? `${await balance(s.usdc)} to ${args[0]}` : `${args[2]} to ${args[1]}`;
    const tries = (saved.withdrawals ??= {});
    const last = pays ? tries[id] : undefined;
    const until = expires(entry);
    let next = { auth: entry.toXdr("base64"), from: ledger, until };
    // A longer one could not be looked up afterwards.
    if (pays && until > ledger + 2 * VALID_LEDGERS) throw new BadRequest("sign a withdrawal for about five minutes");
    const hold = (w: Withdrawal, how: keyof typeof ENDED) => {
      // shortcut: counts as told even if this answer gets lost. When that matters, let the client confirm it.
      w.told = Math.max(w.told, until);
      save();
      answer(ENDED[how](w));
      return new BadRequest(ENDED[how](w), 409);
    };
    if (last) {
      const end = await ending(last, s.usdc, ledger);
      // The same signature can't pay twice. The new one next to it could.
      if (end === "open" && last.call !== text) {
        const wait = "An earlier try to send this much to this address can still go through. Nothing was sent now. "
          + "Look at the balance in about five minutes, and do it again if the money is still there.";
        answer(wait);
        throw new BadRequest(wait, 409);
      }
      if (end === "open") next = last;
      else if (end !== "lost" && !(last.told && until > last.told)) throw hold(last, end);
    }
    try {
      const auth = [signature(next.auth)];
      const reason = await chain.refusal(sponsor, call, auth);
      if (reason) throw new chain.Rejected(reason);
      const { hash } = await chain.submit(sponsor, call, auth, () => {
        if (!pays) return;
        if (tries[id] !== last)
          throw new BadRequest("The same withdrawal was just sent from another window. Nothing was sent now. Try again to see how it ended.", 409);
        // Written before sending, so that not even a crash forgets it.
        tries[id] = { call: text, auth: next.auth, from: next.from, until: next.until, at: Date.now(), landed: false, told: 0 };
        save();
      });
      if (pays) {
        tries[id].landed = true;
        save();
      }
      answer("Signed in the signer app, and done.");
      return { hash };
    } catch (error) {
      if (!(error instanceof chain.Rejected && error.message === USED)) throw error;
      const tried = tries[id];
      if (tried?.auth === next.auth) {
        tried.landed = true;
        throw hold(tried, "landed");
      }
      answer("The earlier try did go through. Nothing was done twice.");
      throw error;
    }
  },
  /** Runs the attack against the live contract with a real signature. Nothing is sent. */
  async "POST /api/attack"(body) {
    needTreasury();
    if (!Object.hasOwn(attacks, body.kind)) throw new BadRequest("unknown attack");
    const { call, auth = [] } = await attacks[body.kind](await status());
    const reason = await chain.refusal(sponsor, call, auth);
    return { blocked: reason !== null, reason };
  },
  /** Localnet only: a wallet spends money. */
  async "POST /api/demo/spend"(body) {
    needTreasury();
    if (!config.local) throw new BadRequest("only on localnet", 404);
    const amount = Math.round(Number(body.amount) * 1_000_000);
    if (!(amount > 0 && amount <= Number.MAX_SAFE_INTEGER)) throw new BadRequest("amount must be a number above zero");
    const wallet = config.wallets.find((w) => w.chain.domain === (body.domain ?? first.chain.domain));
    if (!wallet) throw new BadRequest("there is no wallet on this chain");
    return { hash: await spend(wallet, BigInt(amount) * 10n) };
  },
};

/**
 * A freeze that the owner signed needs no session, so that no lost password gets in its way. Only this one, and only
 * while Stellar still takes it: signatures that were used are public, and sending one again must not mark a new freeze
 * as done or a withdrawal as seen.
 */
async function isFreeze(route: string, body: any) {
  if (route !== "POST /api/owner" || !saved.treasury) return false;
  const call = calls.setFrozen(saved.treasury, true);
  if (body.call !== invokeArgs(call).toXdr("base64")) return false;
  let entry: xdr.SorobanAuthorizationEntry;
  try {
    entry = xdr.SorobanAuthorizationEntry.fromXdr(String(body.auth), "base64");
  } catch {
    return false;
  }
  return ownerSigned(entry, call, saved.treasury, fromHex(await ownerNow()), config.passphrase)
    && !(await chain.refusal(sponsor, call, [entry]));
}

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".png": "image/png", ".webmanifest": "application/manifest+json", ".ttl": "text/turtle; charset=utf-8",
};
/** For search engines, which want whole addresses. The dashboard asks them itself to leave it out. */
const listed: Record<string, (site: string) => [type: string, text: string]> = {
  "/robots.txt": (site) => ["text/plain; charset=utf-8", `User-agent: *\nDisallow: /api/\nSitemap: ${site}/sitemap.xml\n`],
  "/sitemap.xml": (site) => ["application/xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${site}/</loc></url><url><loc>${site}/docs</loc></url></urlset>
`],
};
/** Built files by path, compressed. Their names change with their content. */
const packed = new Map<string, Buffer>();

async function readJson(req: IncomingMessage) {
  // Browsers cannot send this type cross-site without permission, which stops CSRF.
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new BadRequest("send application/json", 415);
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64_000) throw new BadRequest("body too large", 413);
  }
  try {
    return JSON.parse(text) ?? {};
  } catch {
    throw new BadRequest("invalid JSON");
  }
}

/** On every answer, errors too. No other site may frame this one, open it and keep a hand on it, or read from it. */
const GUARDS = {
  "content-security-policy": "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
/** What an order was about, for the activity file. Only what is listed here: never a password, a token or a signature. */
function about({ id, role, call }: any) {
  const short = (value: unknown) => (typeof value === "string" ? value.slice(0, 64) : undefined);
  let words: string | undefined;
  try {
    words = call && describe(readCall(call));
  } catch {} // not a call at all
  return { id: short(id), role: short(role), call: words };
}
async function handle(req: IncomingMessage, res: ServerResponse) {
  for (const [name, value] of Object.entries(GUARDS)) res.setHeader(name, value);
  if (config.domain) res.setHeader("strict-transport-security", "max-age=31536000");
  const reply = (code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  };
  try {
    if (!knownHost(req.headers.host, config.domain ?? config.host)) throw new BadRequest("open this app by its IP address, localhost, HOST or DOMAIN", 421);
    const path = req.url!.split("?")[0];
    const route = `${req.method} ${path}`;
    if (Object.hasOwn(routes, route)) {
      // Other sites, and other servers on this computer, whose pages the browser counts as the same site.
      if (["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"]))) throw new BadRequest("not from another site", 403);
      const body = req.method === "POST" ? await readJson(req) : {};
      let name = "owner's signature";
      if (!OPEN.includes(route) && !(await isFreeze(route, body))) {
        const who = await whoIs(req);
        if (!who) throw new BadRequest("Sign in first.", 401);
        if (!mayAsk(who.role, route)) throw new BadRequest("You can look at this treasury, but not change it. Ask an admin.", 403);
        name = who.name;
      }
      if (req.method === "GET" || OPEN.includes(route)) return reply(200, await routes[route](body, req, res));
      try {
        const answer = await routes[route](body, req, res);
        record(name, path, about(body));
        return reply(200, answer);
      } catch (error) {
        record(name, path, { ...about(body), failed: true });
        throw error;
      }
    }
    if (req.method !== "GET" || path.startsWith("/api/")) return reply(404, { error: "not found" });
    if (Object.hasOwn(listed, path)) {
      const [type, text] = listed[path](`${req.headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${req.headers.host}`);
      return res.writeHead(200, { "content-type": type }).end(text);
    }
    const asset = join(dist, path === "/" ? "index.html" : extname(path) ? path : `${path}.html`);
    if (!asset.startsWith(`${dist}/`) || !types[extname(asset)] || !existsSync(asset)) return reply(404, { error: "not found" });
    const built = path.startsWith("/assets/"), small = built && /\bbr\b/.test(req.headers["accept-encoding"] ?? "");
    if (small && !packed.has(asset))
      packed.set(asset, brotliCompressSync(readFileSync(asset), { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }));
    res.writeHead(200, {
      "content-type": types[extname(asset)],
      ...(built && { "cache-control": "public, max-age=31536000, immutable", vary: "accept-encoding" }),
      ...(small && { "content-encoding": "br" }),
    });
    res.end(small ? packed.get(asset) : readFileSync(asset));
  } catch (error) {
    if (error instanceof BadRequest) return reply(error.status, { error: error.message });
    if (error instanceof chain.Rejected || error instanceof Refused) return reply(422, { error: error.message });
    console.error(error);
    reply(500, { error: "internal error, see the server log" });
  }
}

if (config.local) {
  config.circle.iris = await startAttesters(sponsor);
  shop = await startShop(sponsor, async () => (await status()).usdc);
  // The copies of the other chains are new each time they start.
  if (saved.treasury) {
    const { messenger, usdc } = await status();
    for (const wallet of config.wallets)
      await connect(sponsor, wallet, messenger, usdc).catch((e) => console.error(`${wallet.chain.name}:`, e.message));
  }
}
createServer(handle).listen(config.port, config.host, () => {
  console.log(`Quantum-safe treasury (${config.network}) on http://${config.host}:${config.port}`);
  // The agent works on while the sign-in service is away. The dashboard asks again.
  announce().catch((error) => console.error(error.message));
  loop();
});
