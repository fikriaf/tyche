import "./style.css";
import { animate } from "animejs";
import { usd } from "../../backend/src/agent.ts";
import {
  calls, evmToBytes32, fromHex, invokeArgs, keyFromSeed, keyHash, signCall, toHex, type Call, type Key, type Policy,
} from "../../backend/src/treasury.ts";
import type { Machine, State as Pose } from "./machine.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (id: string, value: string) => {
  if ($(id).textContent !== value) $(id).textContent = value;
};
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) =>
  Object.assign(document.createElement(tag), props);

/** Amounts arrive as strings because JSON has no big integers. */
interface State {
  network: string;
  passphrase: string;
  ledger: number;
  baseWallet: string;
  floor: string;
  target: string;
  ai: string | null;
  thought: string;
  transfers: { hash: string; amount: string; why: string; by: string; at: number; status: string }[];
  treasury?: string;
  status?: {
    owner: string;
    usdc: string;
    frozen: boolean;
    policy: Record<keyof Policy, string>;
    usage: { sent_today: string; exposure: string; returned: string };
  };
  balance?: string;
  remote?: string | null;
  approved?: boolean;
}

// ---------- the owner key stays in this browser ----------

const SEED = "owner-seed";
let owner: Key | null = null;
let ownerHash = "";
function useSeed(hex: string) {
  const seed = fromHex(hex);
  if (seed.length !== 32) throw new Error("This is not a key backup from this app.");
  owner = keyFromSeed(seed);
  ownerHash = toHex(keyHash(owner.publicKey));
  localStorage.setItem(SEED, hex);
}
const stored = localStorage.getItem(SEED);
if (stored) useSeed(stored);

function downloadBackup() {
  const seed = localStorage.getItem(SEED);
  if (!seed) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify({ ownerSeed: seed })], { type: "application/json" }));
  link.download = "treasury-owner-key.json";
  link.click();
  URL.revokeObjectURL(link.href);
}

// ---------- server ----------

async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(explain(data.error)), { refused: res.status < 500 });
  return data;
}

const REASONS: Record<string, string> = {
  UnknownSigner: "This key may not sign for that.",
  StaleTransfer: "This signature was already used or has expired.",
  Frozen: "Transfers are frozen.",
  InvalidAmount: "This total is already saved, or it is more than what went out.",
  DestinationNotApproved: "The owner never approved this wallet.",
  FeeTooHigh: "The bridge fee is over the limit.",
  OverTransferLimit: "This is more than one transfer may move.",
  OverDailyLimit: "This is more than one day may move.",
  OverExposureLimit: "Too much money would be outside.",
  InvalidPolicy: "Limits cannot be negative.",
  InvalidSignature: "The ML-DSA signature is not valid.",
};
const explain = (reason: string) => REASONS[reason] ?? reason;

const toUnits = (value: FormDataEntryValue | null) => {
  const input = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(input)) throw new Error("Enter an amount like 25 or 25.50.");
  const [whole, part = ""] = input.split(".");
  return BigInt(whole + part.padEnd(7, "0"));
};
const plain = (units: string) => {
  const digits = units.padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`.replace(/\.?0+$/, "");
};

let state: State;
let failure = "";
let updated = "";

// ---------- actions ----------

type Say = (message: string, kind?: "busy" | "done" | "bad") => void;

/** Runs one action at a time per control, and reports in the note beside it. */
async function run(control: HTMLElement, work: (say: Say) => Promise<string | undefined>) {
  const note = control.closest(".act")!.querySelector<HTMLElement>(".note")!;
  if (note.classList.contains("busy")) return false;
  const say: Say = (message, kind = "busy") => {
    note.className = `note ${kind}`;
    note.textContent = message;
  };
  say("");
  control.ariaDisabled = "true";
  try {
    const done = await work(say);
    say(done ?? "", "done");
    return done !== undefined;
  } catch (error) {
    say((error as Error).message, "bad");
    return false;
  } finally {
    control.ariaDisabled = null;
    // The button may be gone now. Keep the keyboard where the person was.
    if (!control.checkVisibility() && [control, document.body].includes(document.activeElement as HTMLElement)) note.focus();
  }
}

/** A call and what to say once it is done, or nothing if the person changed their mind. */
type Order = [call: Call, done: string] | undefined;

/** Builds the call here, signs it here, and lets the server pay the fee. */
const asOwner = (control: HTMLElement, make: (treasury: string, usdc: string) => Order | Promise<Order>) =>
  run(control, async (say) => {
    const treasury = state.treasury!;
    const order = await make(treasury, state.status!.usdc);
    if (!order) return;
    say("Signing and sending…");
    const auth = await signCall(owner!, treasury, order[0], state);
    await api("owner", { call: invokeArgs(order[0]).toXdr("base64"), auth: auth.toXdr("base64") }).catch((error) => {
      throw new Error(error.refused
        ? `Refused. ${error.message}`
        : `Not confirmed. It may still go through for about five minutes, so check the numbers before you try again. (${error.message})`);
    });
    await refresh();
    return order[1];
  });

/** Every button with this data-do does the same thing. */
const on = (action: string, make: (treasury: string) => Order) =>
  document.querySelectorAll<HTMLElement>(`[data-do=${action}]`).forEach((button) => {
    button.onclick = () => asOwner(button, make);
  });
on("approve", (t) => {
  const approve = !state.approved;
  return [calls.setDestination(t, evmToBytes32(state.baseWallet), approve), approve ? "Base wallet approved." : "Base wallet removed."];
});
on("freeze", (t) => {
  const freeze = !state.status!.frozen;
  return [calls.setFrozen(t, freeze), freeze ? "Transfers frozen." : "Transfers unfrozen."];
});

const onSubmit = (id: string, make: (f: FormData, t: string, usdc: string) => Order | Promise<Order>) => {
  const form = $<HTMLFormElement>(id);
  form.oninput = () => (form.dataset.edited = "yes");
  form.onreset = () => {
    delete form.dataset.edited;
    setTimeout(draw); // the fields are cleared after this event
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    if (await asOwner(form.querySelector("button")!, (t, usdc) => make(data, t, usdc))) form.reset();
  };
};
onSubmit("limits", (f, t) => [calls.setPolicy(t, {
  per_transfer: toUnits(f.get("per_transfer")),
  per_day: toUnits(f.get("per_day")),
  max_exposure: toUnits(f.get("max_exposure")),
  max_fee: BigInt(state.status!.policy.max_fee),
}), "Limits saved."]);
$("discard").onclick = () => $("per_transfer").focus();
onSubmit("clear", (f, t) => [calls.recordReturn(t, toUnits(f.get("returned"))), "Total saved."]);
onSubmit("withdraw", async (f, t, usdc) => {
  const amount = toUnits(f.get("amount"));
  const to = String(f.get("to")).trim();
  if (amount === 0n) throw new Error("Enter an amount above zero.");
  if (amount > BigInt(state.balance!)) throw new Error(`The treasury holds only ${exact(units(state.balance))}.`);
  let call: Call;
  try {
    call = calls.withdraw(t, usdc, to, amount);
  } catch {
    throw new Error("This is not a Stellar address. Check it for missing or wrong characters.");
  }
  if (await confirmed(exact(amount), to)) return [call, "Withdrawn."];
});

const confirmed = (amount: string, to: string) => new Promise<boolean>((resolve) => {
  const dialog = $<HTMLDialogElement>("confirm");
  text("confirm-amount", amount);
  text("confirm-to", to);
  dialog.returnValue = "";
  dialog.onclose = () => resolve(dialog.returnValue === "yes");
  dialog.showModal();
});

$("create").onclick = () => run($("create"), async (say) => {
  say("Creating the treasury. This takes about half a minute.");
  try {
    if (!owner) useSeed(toHex(crypto.getRandomValues(new Uint8Array(32))));
    downloadBackup();
    await api("setup", { owner: toHex(owner!.publicKey) });
  } catch (error) {
    throw new Error(`The treasury was not created. ${(error as Error).message}`);
  }
  await refresh();
  return "";
});
$("spend").onclick = () => run($("spend"), async (say) => {
  say("Spending…");
  await api("demo/spend", { amount: 40 });
  await refresh();
  return "Spent 40 USDC from the Base wallet.";
});
$("backup").onclick = () => run($("backup"), async () => {
  downloadBackup();
  return "Key backup downloaded.";
});
$("restore").onchange = () => run($("restore"), async () => {
  const input = $<HTMLInputElement>("restore");
  let seed: string, hash: string;
  try {
    seed = JSON.parse(await input.files![0]!.text()).ownerSeed;
    hash = toHex(keyHash(keyFromSeed(fromHex(seed)).publicKey));
  } catch {
    throw new Error("This is not a key backup from this app.");
  } finally {
    input.value = ""; // so the same file can be chosen again
  }
  // Loading it would overwrite the key that is here, maybe the only copy.
  if (hash !== state.status!.owner) throw new Error("This key belongs to another treasury. Nothing changed.");
  useSeed(seed);
  draw();
  return "Key loaded. This browser can sign now.";
});
$("copy").onclick = () => run($("copy"), async () => {
  try {
    await navigator.clipboard.writeText(state.treasury!);
  } catch {
    throw new Error("The browser did not allow copying. Select the address instead.");
  }
  return "Address copied.";
});

const ATTACKS = {
  over_limit: "Send more than one transfer allows",
  wrong_address: "Send to the attacker's wallet",
  steal_usdc: "Take the USDC directly, skipping the bridge",
  raise_limits: "Raise the limits first",
  forged_signature: "Forge a signature without the key",
};
$("attacks").append(...Object.entries(ATTACKS).map(([kind, label]) => {
  const li = el("li", { className: "act" });
  const button = el("button", { textContent: "Try it", className: "button", ariaLabel: `Try it: ${label}` });
  const note = el("p", { className: "note", role: "status", tabIndex: -1 });
  button.onclick = () => run(button, async (say) => {
    say("Trying…");
    const { blocked, reason } = await api("attack", { kind }).catch((error) => {
      throw new Error(`The attempt did not run. ${error.message}`);
    });
    if (!blocked) throw new Error("Not blocked. This is a bug.");
    if (machine && !calm) animate(machine.state, { siege: [0, 1], duration: 2400, ease: "linear" });
    return `Blocked. ${explain(reason)}`;
  });
  li.append(el("span", { textContent: label }), button, note);
  return li;
}));

// ---------- picture ----------

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
let machine: Machine | null = null;
const vault = $<HTMLCanvasElement>("vault");
/** There is one canvas. It goes to the view that has room for it. */
const place = (view: HTMLElement) => {
  const slot = view.querySelector(".slot");
  if (slot && vault.parentElement !== slot) slot.append(vault);
};
const pose: Partial<Pose> = {};
/** Moves the machine to what is true now. Only what changed moves. */
function show(next: Partial<Pose>) {
  const changed = Object.entries(next).filter(([part, value]) => pose[part as keyof Pose] !== value);
  if (!changed.length) return;
  Object.assign(pose, next);
  if (!machine) return;
  if (calm) Object.assign(machine.state, next);
  else animate(machine.state, { ...Object.fromEntries(changed), duration: 1600, ease: "inOutSine" });
}
// Loaded after the numbers, which matter more.
import("./machine.ts").then(({ createMachine }) => {
  machine = createMachine(vault, { calm, card: true });
  if (!machine) throw new Error("no WebGL");
  Object.assign(machine.state, pose);
}).catch(() => document.body.classList.add("flat"));

function picture() {
  const { status } = state;
  const siege = location.hash === "#attack";
  const moving = state.transfers.some((t) => t.status === "sending" || t.status === "burned");
  const flow = moving ? 0.6 : BigInt(state.remote ?? 0) > 0n ? 1 : 0;
  // Money never flies back: a new transfer starts from the vault.
  if (flow < (pose.flow ?? 0)) {
    pose.flow = 0;
    if (machine) machine.state.flow = 0;
  }
  show({
    flow,
    base: state.approved && state.remote !== null && !siege ? 1 : 0,
    cold: status?.frozen ? 1 : 0,
    locked: status ? 1 : 0,
    limits: status ? 1 : 0,
    yaw: siege ? -0.35 : -0.3,
    pitch: 0.16,
    distance: 11.5,
  });
}

// ---------- screen ----------

const short = (id: string) => `${id.slice(0, 6)}…${id.slice(-6)}`;
const units = (value: string | null | undefined) => BigInt(value ?? 0);
/** Cents, unless that would hide part of the amount. */
const exact = (value: bigint) => (value % 100_000n ? `${plain(String(value))} USDC` : usd(value));
const amount = (value: bigint) => usd(value).replace(" USDC", "");
/** The server calls it "exposure", this page "outside at once". */
const friendly = (why: string) => why.replace("the exposure limit", "the limit for money outside at once");

const STATUS: Record<string, string> = {
  sending: "Sending",
  burned: "Left Stellar, on its way to Base",
  arrived: "Arrived on Base",
  failed: "Failed, nothing moved",
};

function draw() {
  const { treasury, status } = state;
  const created = !$("setup").hidden && treasury;
  $("loading").hidden = true;
  $("where").hidden = false;
  $("setup").hidden = Boolean(treasury);
  for (const id of ["nav", "live", "account"]) $(id).hidden = !treasury;
  document.body.classList.toggle("live", Boolean(treasury));
  text("network", state.network === "local" ? "Local network, test money" : "Stellar testnet");
  text("ledger", `Ledger ${state.ledger}`);
  text("treasury", treasury ?? "");
  if (!treasury || !status) {
    place($("setup"));
    return picture();
  }
  if (created) {
    route();
    $("title").focus();
  }
  picture();

  const mine = owner !== null && ownerHash === status.owner;
  $("watching").hidden = mine;
  for (const control of document.querySelectorAll<HTMLButtonElement | HTMLFieldSetElement>("[data-owner]")) control.disabled = !mine;
  const label = (action: string, words: string) =>
    document.querySelectorAll(`[data-do=${action}]`).forEach((button) => (button.textContent = words));
  label("approve", state.approved ? "Remove the Base wallet" : "Approve the Base wallet");
  label("freeze", status.frozen ? "Unfreeze transfers" : "Freeze transfers");
  document.querySelectorAll("[data-wallet]").forEach((place) => (place.textContent = state.baseWallet));

  // Balances
  const safe = units(state.balance);
  const remote = units(state.remote);
  const known = state.remote !== null;
  const coming = state.transfers
    .filter((t) => t.status === "sending" || t.status === "burned")
    .reduce((sum, t) => sum + units(t.amount), 0n);
  text("safe", amount(safe));
  text("safe-note", safe ? "Withdrawing it takes the owner key." : "Send USDC on Stellar to the treasury address to fill it.");
  text("out", known ? amount(remote) : "Unknown");
  $("out-unit").hidden = !known;
  text("out-note", !known ? "Can't read the Base balance right now."
    : coming ? `${usd(coming)} on its way.`
    : status.frozen ? "No refills while transfers are frozen."
    : !state.approved ? "No refills until the owner approves it."
    : `Refilled to ${amount(units(state.target))} when it drops below ${amount(units(state.floor))}.`);
  for (const [id, share] of [["split-safe", safe], ["split-coming", coming], ["split-out", remote]] as const) {
    $(id).style.flexGrow = String(share);
    $(id).hidden = !share; // or its gap still shows
  }
  $("split").style.visibility = known ? "" : "hidden"; // all red would say nothing is on Base

  // Agent
  const held = /^(Base needs money but|The bridge fee)/.test(state.thought);
  const active = !status.frozen && state.approved;
  mode("health", status.frozen ? ["Stopped by the freeze", "cold"]
    : !state.approved ? ["Waiting for approval", "wait"]
    : state.thought.startsWith("Could not act") ? ["Ran into a problem, will try again", "wait"]
    : held ? ["Held back", "wait"]
    : ["Working", "good"]);
  // The agent looks every few seconds, so its last words can be older than the owner's last action.
  text("thought", active && /^(Waiting for a treasury|The owner froze|The Base wallet is not approved)/.test(state.thought)
    ? "Checking the Base wallet." : friendly(state.thought));
  text("job", state.ai
    ? `${state.ai} picks each amount inside the limits. If it can't, a fixed rule does.`
    : "A fixed rule picks each amount, inside the limits.");
  $("next").hidden = !mine || state.approved === true;
  $("held").hidden = !active || !held || !/limit leaves/.test(state.thought);
  const outside = state.thought.includes("exposure limit");
  text("held", outside ? "Record spent or returned money" : "Change limits");
  $<HTMLAnchorElement>("held").href = outside ? "#funds" : "#rules";
  $("demo").hidden = state.network !== "local" || (!state.approved && remote < 400_000_000n);
  $<HTMLButtonElement>("spend").disabled = remote < 400_000_000n;
  text("demo-note", !known ? "Can't read the Base balance right now."
    : remote < 400_000_000n ? "The wallet holds less than 40 USDC now."
    : `Local network demo.${active ? ` Go below ${amount(units(state.floor))} to see a refill.` : ""}`);

  // Limits
  const { policy, usage } = status;
  const exposure = units(usage.exposure);
  const there = remote < exposure ? remote : exposure;
  meter("today", units(usage.sent_today), units(policy.per_day), [units(usage.sent_today)], "Resets at midnight UTC.");
  meter("outside", exposure, units(policy.max_exposure), known ? [there, exposure - there] : [0n, exposure],
    !exposure ? "Nothing is counted as outside." : !known ? "Can't tell how much is still on Base."
    : `${amount(there)} of it is on Base. ${amount(exposure - there)} is spent or on its way.`);

  // Transfers. The server sends the last 20.
  text("log-name", state.transfers.length < 20 ? "Transfers to Base" : "Last 20 transfers to Base");
  const log = JSON.stringify([state.network, state.transfers]);
  if ($("transfers").dataset.log !== log) {
    $("transfers").dataset.log = log;
    $("transfers").replaceChildren(...state.transfers.map(row));
  }
  $("transfers").parentElement!.hidden = !state.transfers.length;
  $("empty").hidden = state.transfers.length > 0;
  text("empty", state.approved ? "No transfers yet." : "No transfers yet. Approve the Base wallet to let the agent start.");

  // Rules, money and key
  mode("approval", state.approved ? ["Approved", "good"] : ["Not approved", "wait"]);
  text("fee", `The agent also can't accept a bridge fee above ${usd(units(policy.max_fee))}. You can't change that here.`);
  text("available", `The treasury holds ${exact(safe)}.`);
  text("returned-hint", `Recorded so far: ${exact(units(usage.returned))}. ${exposure
    ? `You can record up to ${exact(units(usage.returned) + exposure)}.` : "Nothing is outside, so there is nothing to record."}`);
  mode("holds", mine ? ["This browser holds the owner key", "good"] : ["This browser does not hold the owner key", "wait"]);
  $<HTMLButtonElement>("backup").disabled = !mine;
  fill("limits", policy);
  fill("clear", { returned: usage.returned });
}

function mode(id: string, [words, kind]: [words: string, kind: string]) {
  text(id, words);
  $(id).className = `mode ${kind}`;
}

function meter(id: string, used: bigint, limit: bigint, parts: bigint[], note: string) {
  text(id, `${amount(used)} of ${usd(limit)}`);
  text(`${id}-note`, used >= limit ? `Limit reached. ${note}` : note);
  const bar = $(`${id}-bar`);
  bar.ariaValueMax = plain(String(limit));
  bar.ariaValueNow = plain(String(used < limit ? used : limit));
  bar.ariaValueText = $(id).textContent;
  parts.forEach((part, i) => {
    (bar.children[i] as HTMLElement).style.width = `${limit ? Number((part * 1000n) / limit) / 10 : 0}%`;
  });
}

/** Shows the saved values, unless someone is editing them. */
function fill(id: string, values: Record<string, string>) {
  const form = $<HTMLFormElement>(id);
  if (form.dataset.edited) return;
  for (const input of form.querySelectorAll("input")) input.value = plain(values[input.name]);
}

const when = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function row(t: State["transfers"][number]) {
  const tr = el("tr", { role: "row" });
  const cell = (content: string | Node, className = "") => {
    const td = el("td", { role: "cell", className });
    td.append(content);
    tr.append(td);
  };
  const at = new Date(t.at);
  cell(usd(units(t.amount)), "sum");
  cell(STATUS[t.status] ?? t.status, `mode ${t.status}`);
  cell(`${t.by === "ai" ? "AI model" : "Fixed rule"}: ${friendly(t.why)}`, "why");
  cell(el("time", { dateTime: at.toISOString(), textContent: when.format(at) }), "time");
  cell(state.network === "testnet" ? el("a", {
    href: `https://stellar.expert/explorer/testnet/tx/${t.hash}`,
    target: "_blank",
    rel: "noreferrer",
    title: t.hash,
    textContent: short(t.hash),
  }) : el("span", { title: t.hash, textContent: short(t.hash) }), "hash");
  return tr;
}

// ---------- views ----------

const links = [...document.querySelectorAll<HTMLAnchorElement>("#nav a")];
function route() {
  const link = location.hash ? links.find((a) => a.hash === location.hash) : links[0];
  if (!link && links.some((a) => a.ariaCurrent)) return; // the skip link
  for (const a of links) {
    const here = a === (link ?? links[0]);
    a.ariaCurrent = here ? "page" : null;
    const view = $(`view-${a.hash.slice(1)}`);
    view.hidden = !here;
    if (!here) continue;
    place(view);
    text("title", a.textContent!);
    document.title = `${a.textContent} | Tyche Treasury`;
  }
  // What was said about the last action may not be true any more.
  for (const note of document.querySelectorAll(".note:not(.busy)")) {
    note.textContent = "";
    note.className = "note";
  }
}
addEventListener("hashchange", () => {
  if (!links.some((a) => a.hash === location.hash) && location.hash) return;
  route();
  if (!state?.treasury) return;
  picture();
  scrollTo(0, 0);
  $("title").focus({ preventScroll: true });
});
route();

async function refresh() {
  try {
    state = await api<State>("state");
    failure = "";
    updated = when.format(new Date());
    draw();
  } catch (error) {
    failure = `Can't reach the treasury server, trying again every 2 seconds. ${
      state ? `What you see is from ${updated}. ` : ""}(${(error as Error).message})`;
  }
  text("offline", failure);
  $("offline").hidden = !failure;
  if (!state) return void ($("loading").hidden = Boolean(failure));
  mode("mode", failure ? ["Not connected", "wait"]
    : state.status?.frozen ? ["Frozen", "cold"]
    : state.approved ? ["Active", "good"]
    : ["Needs approval", "wait"]);
}

(async function poll() {
  await refresh();
  setTimeout(poll, 2_000);
})();
