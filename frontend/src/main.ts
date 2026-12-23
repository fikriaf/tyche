import "./style.css";
import gsap from "gsap";
import {
  calls, describe, evmToBytes32, exact, fromHex, invokeArgs, keyFromSeed, keyHash, readCall, signCall, toHex, usd, VALID_LEDGERS,
  type Call, type Key, type Policy,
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
  onTheWay?: string;
  approved?: boolean;
  /** Earlier Base wallets the treasury would still pay. */
  oldWallets?: string[];
  /** What the signer app was asked to sign, and how that ended. */
  request?: { call: string; answer?: string };
}

// ---------- the owner key: in the signer app, or for a demo in this browser ----------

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
  link.href = URL.createObjectURL(new Blob([JSON.stringify({ ownerSeed: seed, treasury: state?.treasury })], { type: "application/json" }));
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
  KeysMustDiffer: "The agent and the owner need different keys.",
};
const DONE_BEFORE = "The earlier try did go through. Nothing was done twice.";
REASONS["nonce already exists for address"] = DONE_BEFORE;
const explain = (reason: string) => REASONS[reason] ?? reason;

const toUnits = (value: FormDataEntryValue | null) => {
  const input = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(input)) throw new Error("Enter an amount like 25 or 25.50.");
  const [whole, part = ""] = input.split(".");
  return BigInt(whole + part.padEnd(7, "0"));
};

let state: State;
let failure = "";
const mine = () => owner !== null && ownerHash === state.status?.owner;

/**
 * Builds the call here, signs it here, and lets the server pay the fee. The
 * question shows what is really signed, whatever the server or a page on top of
 * this one made it look like.
 */
async function asOwner(done: string, make: (treasury: string, usdc: string) => Call | Promise<Call>): Promise<boolean> {
  const note = $("owner-note");
  note.className = "";
  let id = "";
  try {
    const { treasury, status } = state;
    const call = await make(treasury!, status!.usdc);
    if (!mine()) {
      await api("request", { call: invokeArgs(call).toXdr("base64") });
      await refresh();
      return true;
    }
    if (!confirm(`Sign this with the owner key?\n\n${describe(call)}`)) {
      text("owner-note", "Nothing was signed.");
      return false;
    }
    text("owner-note", "Signing and sending…");
    await refresh(); // the question may have waited longer than a signature lives
    // A try that seemed to fail may still land. Sending the same signature again
    // cannot do it twice, a new one could.
    id = invokeArgs(call).toXdr("base64");
    const last = JSON.parse(sessionStorage.getItem(id) ?? "null");
    const auth = last && state.ledger <= last.until ? last.auth : (await signCall(owner!, treasury!, call, state)).toXdr("base64");
    if (auth !== last?.auth) sessionStorage.setItem(id, JSON.stringify({ auth, until: state.ledger + VALID_LEDGERS }));
    await api("owner", { call: id, auth });
    sessionStorage.removeItem(id);
    await refresh();
    text("owner-note", done);
    return true;
  } catch (error) {
    const { message } = error as Error;
    if (message === DONE_BEFORE || message.startsWith("Exactly this withdrawal was sent")) sessionStorage.removeItem(id);
    note.className = "bad";
    text("owner-note", message);
    return false;
  }
}

// ---------- screen ----------

const STATUS: Record<string, string> = {
  sending: "Sending",
  burned: "Left Stellar, on its way to Base",
  undelivered: "Left Stellar, but Circle did not deliver it",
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
  const way = BigInt(state.onTheWay!);
  text("out", (state.remote === null ? "Base balance unavailable" : `${usd(out)} outside`) + (way ? `, ${usd(way)} on its way` : ""));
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

  $("backup").hidden = !mine();
  if (!mine() && $("owner-note").className !== "bad") {
    const { request } = state;
    text("owner-note", !request ? "The owner key is not in this browser. Your signer app will ask you to approve what you choose here."
      : request.answer ?? `Open your signer app to approve this: ${describe(readCall(request.call))}`);
  }
  text("approve", state.approved ? "Remove the Base wallet" : "Approve the Base wallet");
  $("approve").className = state.approved ? "pill" : "pill main";
  text("freeze", status.frozen ? "Unfreeze transfers" : "Freeze transfers");
  drawOldWallets(state.oldWallets!);
  fill("limits", status.policy);
  fill("clear", { returned: status.usage.returned });
}

/** Shows the saved values, unless someone is editing them. */
function fill(id: string, values: Record<string, string>) {
  const form = $<HTMLFormElement>(id);
  if (form.contains(document.activeElement) || form.dataset.edited) return;
  for (const input of form.querySelectorAll("input")) input.value = exact(values[input.name]);
}

function drawOldWallets(wallets: string[]) {
  const box = $("old-wallets");
  // Drawn again only when it changed, so a button keeps its focus.
  if (box.dataset.shown === String(wallets)) return;
  box.dataset.shown = String(wallets);
  box.replaceChildren(...wallets.map((wallet) => {
    const button = Object.assign(document.createElement("button"), { className: "pill", textContent: `Remove ${wallet}` });
    button.onclick = () => asOwner("Old wallet removed.", (t) => calls.setDestination(t, evmToBytes32(wallet), false));
    return button;
  }));
  if (wallets.length) box.prepend(Object.assign(document.createElement("p"), {
    textContent: "The agent no longer uses these Base wallets, but the treasury still lets it pay them.",
  }));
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

text("here", location.origin);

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
$("new-agent").onclick = () =>
  asOwner("The agent has a new key.", async (t) => calls.setAgent(t, fromHex((await api("agent-key", {})).agent)));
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
    if (!(await asOwner(done, (t, usdc) => make(data, t, usdc)))) return;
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
