// What this browser remembers about the person using it. None of it is sent anywhere.
import { useSyncExternalStore } from "react";

const DEFAULTS = {
  name: "",
  /** A small square picture as a data URL. */
  photo: "",
  github: "",
  x: "",
  vault: true,
  exactTimes: false,
  alerts: false,
  alertOn: { arrived: true, stopped: true, left: true },
  /** Null until the person chooses: then the browser's region decides. Empty means USDC only. */
  currency: null as string | null,
};
export type Settings = typeof DEFAULTS;

const KEY = "settings";
let settings = DEFAULTS;
try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  settings = { ...DEFAULTS, ...saved, alertOn: { ...DEFAULTS.alertOn, ...saved.alertOn } };
} catch {} // Not readable: start again from the defaults.

const watchers = new Set<() => void>();
export function change(part: Partial<Settings>) {
  const next = { ...settings, ...part };
  localStorage.setItem(KEY, JSON.stringify(next));
  settings = next;
  watchers.forEach((changed) => changed());
}
const watch = (changed: () => void) => {
  watchers.add(changed);
  return () => void watchers.delete(changed);
};
export const useSettings = () => useSyncExternalStore(watch, () => settings);

// ---------- links to other sites ----------

export const SITES = {
  github: { label: "GitHub", url: "https://github.com/", valid: /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i },
  x: { label: "X", url: "https://x.com/", valid: /^\w{1,15}$/ },
};
/** The username in "name", "@name" or a link to the profile. */
export function username(site: keyof typeof SITES, text: string) {
  const name = text.trim()
    .replace(/^(https?:\/\/)?(www\.)?(github|x|twitter)\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/$/, "");
  if (name && !SITES[site].valid.test(name)) throw new Error(`This does not look like a username on ${SITES[site].label}.`);
  return name;
}
