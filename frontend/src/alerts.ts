// Browser notifications for what happens while the owner looks at something else.
import { useEffect, useRef } from "react";
import { chainOf } from "../../backend/src/chains.ts";
import { usd } from "../../backend/src/treasury.ts";
import { blockedBy } from "./news.ts";
import { useSettings } from "./settings.ts";
import { exact, inWallets, isLive, pendingKnown, spent, units, walletWords, type Live, type State } from "./treasury.ts";

const tell = (title: string, body?: string) => {
  const alert = new Notification(title, { body, icon: "/icon.svg", tag: title });
  alert.onclick = () => {
    window.focus();
    alert.close();
  };
};

/** The person can take the permission back in the browser at any time. */
export const mayAlert = () => "Notification" in window && Notification.permission === "granted";

/** Asks the browser for permission and shows a first alert, because some browsers agree and then show nothing. */
export async function turnOnAlerts() {
  if (!("Notification" in window)) throw new Error("This browser can't show alerts.");
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("The browser blocked alerts. Allow notifications for this site in the browser, then try again.");
  try {
    tell("Alerts are on", "You will see news about your treasury here.");
  } catch {
    throw new Error("This browser can't show alerts from a page. Try it on a computer.");
  }
}

export type AlertSnapshot = { moving: string[]; blocked?: string; out: bigint };

/** Computes the next alert snapshot and any user-facing notifications without side effects. */
export function nextAlertState(was: AlertSnapshot | undefined, state: Live, gone: bigint) {
  const blocked = blockedBy(state);
  const moving = state.transfers.filter((t) => t.status === "sending" || t.status === "burned").map((t) => t.hash);
  const known = inWallets(state) !== null && pendingKnown(state);
  // Everything that ever left the wallets, so recording some of it does not look like new spending.
  // `gone` starts at zero and takes a few seconds, so the first look counts what is missing already.
  const out = known ? units(state.status.usage.returned) + (was ? gone : spent(state)) : (was?.out ?? units(state.status.usage.returned));
  const left = was && known ? out - was.out : 0n;
  const isNew = left >= 10_000_000n; // less than 1 USDC is mostly bridge fees
  const next: AlertSnapshot = { moving, blocked, out: !was || isNew ? out : was.out };
  const notes: { kind: "arrived" | "stopped" | "left"; title: string; body?: string }[] = [];
  if (was) {
    for (const t of state.transfers)
      if (t.status === "arrived" && was.moving.includes(t.hash))
        notes.push({ kind: "arrived", title: `${usd(units(t.amount))} arrived on ${chainOf(t.domain).name}` });
    if (blocked && !was.blocked) notes.push({ kind: "stopped", title: "Refills stopped", body: `Stopped by ${blocked}.` });
    if (isNew) notes.push({ kind: "left", title: `${exact(left)} left your ${walletWords(state)}`, body: "If it wasn't you, freeze transfers." });
  }
  return { next, notes };
}

/** Compares each new state with the one before. Says nothing while the page is in view. */
export function useAlerts(state: State | undefined, gone: bigint) {
  const { alerts, alertOn } = useSettings();
  const before = useRef<AlertSnapshot>(undefined);
  useEffect(() => {
    if (!state && before.current) {
      before.current = undefined;
      if (alerts && document.hidden) tell("You are signed out", "Sign in again to get alerts about your treasury.");
    }
    if (!state || !isLive(state)) return;
    const { next, notes } = nextAlertState(before.current, state, gone);
    before.current = next;
    if (!alerts || !document.hidden) return;
    for (const note of notes) if (alertOn[note.kind]) tell(note.title, note.body);
  }, [state, gone, alerts, alertOn]);
}
