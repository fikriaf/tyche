// The treasury's money over time, and what it is worth in other currencies.
import { useEffect, useSyncExternalStore } from "react";
import { useSettings } from "./settings.ts";
import { api, units } from "./treasury.ts";

/** USDC that went in or out, as the server read it from the chain. */
export type Movement = {
  id: string;
  hash: string;
  at: number;
  amount: string;
  out: boolean;
  /** Null when USDC was created or destroyed instead of sent. */
  other: string | null;
  /** The number of the chain, when the agent sent it. Ethereum's is 0. */
  refill?: number;
  /** The web address the agent bought from, when the purse paid instead of the treasury. */
  paid?: string;
};
export interface Money {
  /** Nothing is known about the time before this. */
  since: number;
  balance: string;
  list: Movement[];
}

/** One answer for everything on screen, asked for again as long as something shows it. */
function shared<T>(path: string, every: number) {
  let value: T | undefined, timer = 0;
  const watchers = new Set<() => void>();
  async function ask() {
    try {
      value = await api<T>(path);
      watchers.forEach((changed) => changed());
    } catch {} // The page already says when the server is gone. The last answer stays.
    clearTimeout(timer);
    if (watchers.size) timer = window.setTimeout(ask, value == null ? 10_000 : every);
  }
  const watch = (changed: () => void) => {
    watchers.add(changed);
    if (watchers.size === 1) void ask();
    return () => {
      watchers.delete(changed);
      if (!watchers.size) clearTimeout(timer);
    };
  };
  return { ask, use: () => useSyncExternalStore(watch, () => value) };
}

const history = shared<Money>("money", 10_000);
/** Asks again at once when the balance on screen has moved. */
export function useMoney(balance: string | undefined) {
  const money = history.use();
  useEffect(() => {
    if (money && money.balance !== balance) void history.ask();
  }, [balance]);
  return money;
}

export type Point = { at: number; balance: bigint; move?: Movement };
/** The balance after every change, counted back from what the treasury holds now. */
export function balanceOverTime({ since, balance, list }: Money, now: number): Point[] {
  const change = (m: Movement) => (m.out ? -units(m.amount) : units(m.amount));
  let held = list.reduce((left, m) => left - change(m), units(balance));
  // An empty treasury has no story yet, so the line starts with the first money.
  const points: Point[] = [{ at: held > 0n || !list.length ? since : list[0].at, balance: held }];
  for (const move of list) points.push({ at: move.at, balance: (held += change(move)), move });
  points.push({ at: Math.max(now, points.at(-1)!.at), balance: held });
  return points;
}
/** The same line from a later start. */
export function from(points: Point[], start: number): Point[] {
  const before = points.findLast((p) => p.at <= start);
  return before ? [{ at: start, balance: before.balance }, ...points.filter((p) => p.at > start)] : points;
}

export type Side = { other: string | null; sum: bigint; count: number };
/** Money per address, the largest first. Everything after `most` becomes one group without an address. */
export function perAddress(list: Movement[], most: number): { top: Side[]; rest?: Side & { addresses: number } } {
  const sides = new Map<string | null, Side>();
  for (const { other, amount } of list) {
    const side = sides.get(other) ?? { other, sum: 0n, count: 0 };
    sides.set(other, { ...side, sum: side.sum + units(amount), count: side.count + 1 });
  }
  const all = [...sides.values()].sort((a, b) => (a.sum < b.sum ? 1 : a.sum > b.sum ? -1 : 0));
  if (all.length <= most) return { top: all };
  const others = all.slice(most - 1);
  return {
    top: all.slice(0, most - 1),
    rest: {
      other: null,
      addresses: others.length,
      sum: others.reduce((sum, side) => sum + side.sum, 0n),
      count: others.reduce((sum, side) => sum + side.count, 0),
    },
  };
}

/** Every place that money can have passed on its way to this one, and every place it can have reached from here. */
export function trace(steps: { source: string; target: string }[], place: string) {
  const follow = (from: "source" | "target", to: "source" | "target") => {
    const seen = new Set([place]);
    for (const at of seen) for (const step of steps) if (step[from] === at) seen.add(step[to]); // also visits what it adds
    return seen;
  };
  return new Set([...follow("target", "source"), ...follow("source", "target")]);
}

// ---------- other currencies ----------

export interface Rates {
  date: string;
  rates: Record<string, number>;
}
const rates = shared<Rates | null>("rates", 30 * 60_000);
export const useRates = rates.use;

const REGIONS: Record<string, string> = {
  AU: "AUD", BR: "BRL", CA: "CAD", CH: "CHF", CN: "CNY", CZ: "CZK", DK: "DKK", GB: "GBP", HK: "HKD", HU: "HUF", ID: "IDR",
  IL: "ILS", IN: "INR", IS: "ISK", JP: "JPY", KR: "KRW", MX: "MXN", MY: "MYR", NO: "NOK", NZ: "NZD", PH: "PHP", PL: "PLN",
  RO: "RON", SE: "SEK", SG: "SGD", TH: "THB", TR: "TRY", ZA: "ZAR",
  ...Object.fromEntries("AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK".split(" ").map((region) => [region, "EUR"])),
};
/** Many people in Indonesia use an English browser, so the clock is asked first. */
export const currencyAt = (language: string, timeZone: string) =>
  /^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/.test(timeZone) ? "IDR" : REGIONS[language.match(/[-_]([A-Z]{2})\b/)?.[1] ?? ""] ?? "";
const here = () => currencyAt(navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone);

export const currencyName = (code: string) => new Intl.DisplayNames("en", { type: "currency" }).of(code) ?? code;
export const inCurrency = (dollars: number, code: string, rate: number) =>
  new Intl.NumberFormat("en", {
    style: "currency", currency: code, currencyDisplay: "narrowSymbol", maximumFractionDigits: rate > 50 ? 0 : 2, minimumFractionDigits: rate > 50 ? 0 : 2,
  }).format(dollars * rate);

/** A typed number. Commas only between thousands: in many countries "1,5" is one and a half, not 15. */
export const number = (text: string) => (/^(\d+|\d{1,3}(,\d{3})+)(\.\d*)?$/.test(text.trim()) ? Number(text.replaceAll(",", "")) : null);

/** The currency to show beside USDC, if there is one and its rate is known. */
export function useCurrency() {
  const { currency } = useSettings();
  const answer = useRates();
  const code = currency ?? here();
  const rate = answer?.rates[code];
  return {
    code,
    show: (value: bigint) => (rate ? inCurrency(Number(value) / 1e7, code, rate) : null),
  };
}
