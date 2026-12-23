// Browser notifications for what happens while the owner looks at something else.
import { useEffect, useRef } from "react";
import { chainOf } from "../../backend/src/chains.ts";
import { usd } from "../../backend/src/treasury.ts";
import { blockedBy } from "./news.ts";
import { useSettings } from "./settings.ts";
import { exact, isLive, spent, units, walletWords, type State } from "./treasury.ts";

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

/** Compares each new state with the one before. Says nothing while the page is in view. */
export function useAlerts(state: State | undefined, gone: bigint) {
  const { alerts, alertOn } = useSettings();
  const before = useRef<{ moving: string[]; blocked?: string; out: bigint }>(undefined);
  useEffect(() => {
    if (!state && before.current) {
      before.current = undefined;
      if (alerts && document.hidden) tell("You are signed out", "Sign in again to get alerts about your treasury.");
    }
    if (!state || !isLive(state)) return;
    const was = before.current;
    const blocked = blockedBy(state);
    const moving = state.transfers.filter((t) => t.status === "sending" || t.status === "burned").map((t) => t.hash);
    // Everything that ever left the wallets, so recording some of it does not look like new spending.
    // `gone` starts at zero and takes a few seconds, so the first look counts what is missing already.
    const out = units(state.status.usage.returned) + (was ? gone : spent(state));
    const left = was ? out - was.out : 0n;
    const isNew = left >= 10_000_000n; // less than 1 USDC is mostly bridge fees
    before.current = { moving, blocked, out: !was || isNew ? out : was.out };
    if (!was || !alerts || !document.hidden) return;
    if (alertOn.arrived) for (const t of state.transfers)
      if (t.status === "arrived" && was.moving.includes(t.hash)) tell(`${usd(units(t.amount))} arrived on ${chainOf(t.domain).name}`);
    if (alertOn.stopped && blocked && !was.blocked) tell("Refills stopped", `Stopped by ${blocked}.`);
    if (alertOn.left && isNew) tell(`${exact(left)} left your ${walletWords(state)}`, "If it wasn't you, freeze transfers.");
  }, [state, gone, alerts, alertOn]);
}
