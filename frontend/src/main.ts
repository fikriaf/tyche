import "./style.css";
import gsap from "gsap";
import { usd } from "../../backend/src/agent.ts";
import {
  calls, evmToBytes32, fromHex, invokeArgs, keyFromSeed, keyHash, signCall, toHex, type Call, type Key, type Policy,
} from "../../backend/src/treasury.ts";

import { createVault } from "./scene.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (id: string, value: string) => {
  if ($(id).textContent !== value) $(id).textContent = value;
};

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
  if (!res.ok) throw new Error(explain(data.error));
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

/** Builds the call here, signs it here, and lets the server pay the fee. */
async function asOwner(done: string, make: (treasury: string, usdc: string) => Call) {
  text("owner-note", "Signing and sending…");
  $("owner-note").className = "";
  try {
    const { treasury, status } = state;
    const call = make(treasury!, status!.usdc);
    const auth = await signCall(owner!, treasury!, call, state);
    await api("owner", { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") });
    await refresh();
    text("owner-note", done);
  } catch (error) {
    $("owner-note").className = "bad";
    text("owner-note", (error as Error).message);
  }
}

// ---------- screen ----------

const STATUS: Record<string, string> = {
  sending: "Sending",
  burned: "Left Stellar, on its way to Base",
  arrived: "Arrived on Base",
  failed: "Failed, nothing moved",
};

const vault = createVault($<HTMLCanvasElement>("scene"), { safe: $("tag-safe"), out: $("tag-out") });

function draw() {
  const { treasury, status } = state;
  const network = state.network === "local" ? "Local network" : "Stellar testnet";
  text("where", `/ ${network}\n/ Ledger ${state.ledger}${treasury ? `\n/ ${treasury.slice(0, 6)}…${treasury.slice(-6)}` : ""}`);
  $("where").title = treasury ?? "";
  $("setup").hidden = Boolean(treasury);
  for (const id of ["nav", "split", "down", "thought", "tag-safe", "tag-out"]) $(id).hidden = !treasury;
  if ($("live").hidden === Boolean(treasury)) {
    $("live").hidden = !treasury;
    vault?.follow();
  }
  if (!treasury || !status) return;

  const safe = BigInt(state.balance!);
  const exposure = BigInt(status.usage.exposure);
  const limit = BigInt(status.policy.max_exposure);
  const remote = BigInt(state.remote ?? 0);
  const out = remote < exposure ? remote : exposure;
  text("safe", `${usd(safe)} quantum-safe`);
  text("out", state.remote === null ? "Base balance unavailable" : `${usd(out)} outside`);
  text("limit", `${usd(exposure)} of ${usd(limit)} outside limit used`);
  const total = Number(safe + exposure) || 1;
  $("bar-safe").style.flexGrow = String(Number(safe) / total);
  $("bar-gone").style.flexGrow = String(Number(exposure - out) / total);
  $("bar-out").style.flexGrow = String(Number(out) / total);
  $("bar-limit").style.right = `${Math.min(100, (Number(limit) / total) * 100)}%`;
  vault?.show(Number(out) / (Number(safe + out) || 1), status.frozen);

  text("thought", state.thought);
  text("job", `The agent keeps the Base wallet between ${usd(BigInt(state.floor))} and ${usd(BigInt(state.target))}. ${
    state.ai ? `${state.ai} picks the amount inside the rules. If it can't, a fixed rule does.` : "A fixed rule picks the amount."}`);
  $("spend").hidden = state.network !== "local";
  $<HTMLButtonElement>("spend").disabled = remote < 400_000_000n;
  $("transfers").replaceChildren(...(state.transfers.length ? state.transfers.map(row) : [empty()]));

  const mine = owner !== null && ownerHash === status.owner;
  $<HTMLFieldSetElement>("owner").disabled = !mine;
  if (!mine) text("owner-note", "This browser does not hold the owner key. Use a key backup to take control.");
  text("approve", state.approved ? "Remove the Base wallet" : "Approve the Base wallet");
  $("approve").className = state.approved ? "pill" : "pill main";
  text("freeze", status.frozen ? "Unfreeze transfers" : "Freeze transfers");
  fill("limits", status.policy);
  fill("clear", { returned: status.usage.returned });
}

/** Shows the saved values, unless someone is editing them. */
function fill(id: string, values: Record<string, string>) {
  const form = $<HTMLFormElement>(id);
  if (form.contains(document.activeElement) || form.dataset.edited) return;
  for (const input of form.querySelectorAll("input")) input.value = plain(values[input.name]);
}

const empty = () => Object.assign(document.createElement("li"), {
  textContent: state.approved ? "No transfers yet." : "No transfers yet. Approve the Base wallet to let the agent start.",
});

function row(t: State["transfers"][number]) {
  const li = document.createElement("li");
  const amount = Object.assign(document.createElement("strong"), { textContent: usd(BigInt(t.amount)) });
  const why = Object.assign(document.createElement("small"), {
    textContent: `${t.by === "ai" ? "Model" : "Rule"}: ${t.why}`,
  });
  const tx = document.createElement("small");
  if (state.network === "testnet") {
    const link = Object.assign(document.createElement("a"), {
      href: `https://stellar.expert/explorer/testnet/tx/${t.hash}`,
      target: "_blank",
      rel: "noreferrer",
      textContent: `Transaction ${t.hash}`,
    });
    tx.append(link);
  } else tx.textContent = `Transaction ${t.hash}`;
  li.append(amount, STATUS[t.status], why, tx);
  return li;
}

const ATTACKS = {
  over_limit: "Send more than one transfer allows",
  wrong_address: "Send to the attacker's wallet",
  steal_usdc: "Take the USDC directly, skipping the bridge",
  raise_limits: "Raise the limits first",
  forged_signature: "Forge a signature without the key",
};
$("attacks").append(...Object.entries(ATTACKS).map(([kind, label]) => {
  const li = document.createElement("li");
  const button = Object.assign(document.createElement("button"), { textContent: "Try it", className: "pill" });
  button.setAttribute("aria-label", `Try it: ${label}`);
  const result = document.createElement("span");
  result.setAttribute("role", "status");
  button.onclick = async () => {
    result.textContent = "Trying…";
    try {
      const { blocked, reason } = await api("attack", { kind });
      vault?.attack(blocked);
      result.className = blocked ? "" : "bad";
      result.textContent = blocked ? `Blocked. ${explain(reason)}` : "Not blocked. This is a bug.";
    } catch (error) {
      result.textContent = (error as Error).message;
    }
  };
  li.append(label, button, result);
  return li;
}));

// ---------- actions ----------

$("create").onclick = async () => {
  const button = $<HTMLButtonElement>("create");
  button.disabled = true;
  text("setup-note", "Creating the treasury. This takes about half a minute.");
  try {
    if (!owner) useSeed(toHex(crypto.getRandomValues(new Uint8Array(32))));
    downloadBackup();
    await api("setup", { owner: toHex(owner!.publicKey) });
    await refresh();
  } catch (error) {
    text("setup-note", `The treasury was not created. ${(error as Error).message}`);
  }
  button.disabled = false;
};
$("approve").onclick = () => {
  const approve = !state.approved;
  asOwner(approve ? "Base wallet approved." : "Base wallet removed.", (t) =>
    calls.setDestination(t, evmToBytes32(state.baseWallet), approve));
};
$("freeze").onclick = () => {
  const freeze = !state.status!.frozen;
  asOwner(freeze ? "Transfers frozen." : "Transfers unfrozen.", (t) => calls.setFrozen(t, freeze));
};
$("spend").onclick = async () => {
  await api("demo/spend", { amount: 40 }).catch((e) => text("thought", e.message));
  await refresh();
};
$("backup").onclick = downloadBackup;
$<HTMLInputElement>("restore").onchange = async (event) => {
  try {
    useSeed(JSON.parse(await (event.target as HTMLInputElement).files![0].text()).ownerSeed);
    text("owner-note", "Key loaded.");
    draw();
  } catch {
    text("owner-note", "This is not a key backup from this app.");
  }
};

const onSubmit = (id: string, done: string, make: (f: FormData, t: string, usdc: string) => Call) => {
  const form = $<HTMLFormElement>(id);
  form.oninput = () => (form.dataset.edited = "yes");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    await asOwner(done, (t, usdc) => make(data, t, usdc));
    if ($("owner-note").className) return;
    delete form.dataset.edited;
    form.reset();
    (document.activeElement as HTMLElement)?.blur();
    draw();
  };
};
onSubmit("limits", "Limits saved.", (f, t) => calls.setPolicy(t, {
  per_transfer: toUnits(f.get("per_transfer")),
  per_day: toUnits(f.get("per_day")),
  max_exposure: toUnits(f.get("max_exposure")),
  max_fee: BigInt(state.status!.policy.max_fee),
}));
onSubmit("clear", "Total saved.", (f, t) => calls.recordReturn(t, toUnits(f.get("returned"))));
onSubmit("withdraw", "Withdrawn.", (f, t, usdc) => calls.withdraw(t, usdc, String(f.get("to")).trim(), toUnits(f.get("amount"))));

async function refresh() {
  try {
    state = await api<State>("state");
    failure = "";
    draw();
  } catch (error) {
    failure = `Can't reach the treasury server. ${(error as Error).message}`;
  }
  text("offline", failure);
  $("offline").hidden = !failure;
}
// The headline assembles once. Screen readers get it whole.
const title = document.querySelector("h1")!;
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  title.setAttribute("aria-label", title.textContent!);
  const letters = [...title.textContent!].map((c) =>
    Object.assign(document.createElement("span"), { textContent: c, ariaHidden: "true" }));
  title.replaceChildren(...letters);
  gsap.from(letters, { yPercent: 60, opacity: 0, duration: 0.9, ease: "expo.out", stagger: 0.025, delay: 0.3 });
}

(async function poll() {
  await refresh();
  setTimeout(poll, 2_000);
})();
