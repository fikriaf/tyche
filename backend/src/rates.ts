// What one US dollar is worth in other currencies. Only for showing amounts: no rule or transfer uses it.
export interface Rates {
  date: string;
  rates: Record<string, number>;
}

/** European Central Bank rates, once per working day, free and without a key. Nothing about the user is sent. */
const SOURCE = "https://api.frankfurter.dev/v1/latest?base=USD";
const HOUR = 3_600_000;

/** Keeps only what looks like a rate, so a broken answer never reaches the screen. */
export function clean(answer: any): Rates {
  const rates = Object.fromEntries(
    Object.entries(answer?.rates ?? {}).filter(([code, rate]) => /^[A-Z]{3}$/.test(code) && Number.isFinite(rate) && (rate as number) > 0),
  ) as Record<string, number>;
  if (answer?.base !== "USD" || !/^\d{4}-\d\d-\d\d$/.test(answer.date) || !Object.keys(rates).length) throw new Error("no rates in the answer");
  return { date: answer.date, rates };
}

let kept: Rates | null = null;
let next = 0;
/** Null until the first answer. After that an old answer is better than none, and it carries its date. */
export async function readRates(): Promise<Rates | null> {
  if (Date.now() < next) return kept;
  next = Date.now() + HOUR / 12;
  try {
    const res = await fetch(SOURCE, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    kept = clean(await res.json());
    next = Date.now() + 6 * HOUR;
  } catch (error) {
    console.error("exchange rates: %o", (error as Error).message);
  }
  return kept;
}
