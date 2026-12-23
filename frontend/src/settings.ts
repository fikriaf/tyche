// What this browser remembers about the person using it. None of it is sent anywhere.
import { useSyncExternalStore } from "react";

const DEFAULTS = {
  name: "",
  /** A small square picture as a data URL. */
  photo: "",
  /** A line about the person, and their website. */
  bio: "",
  site: "",
  github: "",
  x: "",
  /** When this browser last saw a backup of the owner key, and of which one (its hash). */
  backup: null as { key: string; at: number } | null,
  vault: true,
  exactTimes: false,
  alerts: false,
  alertOn: { arrived: true, stopped: true, left: true },
  /** Null until the person chooses: then the browser's region decides. Empty means USDC only. */
  currency: null as string | null,
};
export type Settings = typeof DEFAULTS;

const KEY = "settings";
/** Whose profile this is, in a team. People who share a browser share the other settings only. */
let person: string | undefined;
const profileKey = () => (person ? `profile ${person}` : KEY);
function load(key: string): Partial<Settings> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}
const profileOf = ({ name = "", photo = "", bio = "", site = "", github = "", x = "" }: Partial<Settings>) => ({ name, photo, bio, site, github, x });
function read(): Settings {
  const saved = load(KEY);
  return { ...DEFAULTS, ...saved, ...profileOf(load(profileKey())), alertOn: { ...DEFAULTS.alertOn, ...saved.alertOn } };
}
let settings = read();
export const current = () => settings;

const watchers = new Set<() => void>();
export function change(part: Partial<Settings>) {
  const next = { ...settings, ...part };
  try {
    // The profile under KEY belongs to whoever used this browser without a team.
    localStorage.setItem(KEY, JSON.stringify(person ? { ...next, ...profileOf(load(KEY)) } : next));
    if (person) localStorage.setItem(profileKey(), JSON.stringify(profileOf(next)));
  } catch {} // Blocked: it lasts until the page is closed.
  settings = next;
  watchers.forEach((changed) => changed());
}
/** Nobody with one account, or with the owner's key. */
export function showProfileOf(who: string | undefined) {
  if (who === person) return;
  person = who;
  settings = read();
  watchers.forEach((changed) => changed());
}
// Another tab saved something. Without this, the next change here would undo it.
globalThis.addEventListener?.("storage", ({ key }) => {
  if (key !== KEY && key !== profileKey() && key !== null) return;
  settings = read();
  watchers.forEach((changed) => changed());
});
const watch = (changed: () => void) => {
  watchers.add(changed);
  return () => void watchers.delete(changed);
};
export const useSettings = () => useSyncExternalStore(watch, current);

// ---------- links to other sites ----------

export const SITES = {
  github: { label: "GitHub", url: "https://github.com/", valid: /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i },
  x: { label: "X", url: "https://x.com/", valid: /^\w{1,15}$/ },
};
/** A web address, with https:// when the person left it out. */
export function website(text: string) {
  const typed = text.trim();
  if (!typed) return "";
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`);
    if (/^https?:$/.test(url.protocol) && url.hostname.includes(".") && !url.username) return url.href;
  } catch {} // not an address at all
  throw new Error("Enter an address like example.com.");
}
/** The username in "name", "@name" or a link to the profile. */
export function username(site: keyof typeof SITES, text: string) {
  const name = text.trim()
    .replace(/^(https?:\/\/)?(www\.)?(github|x|twitter)\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/$/, "");
  if (name && !SITES[site].valid.test(name)) throw new Error(`This does not look like a username on ${SITES[site].label}.`);
  return name;
}
