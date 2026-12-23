// Explains the treasury's money like an accountant would. Every figure comes from the network and this server's own
// records. The model only finds the words: it gets amounts and nothing that strangers wrote, and a text with a number
// that is not in the books is thrown away. Then the fixed words stay.
import { ChatOpenRouter } from "@langchain/openrouter";
import type { Movement } from "./history.ts";
import { usd } from "./treasury.ts";

const DAY = 86_400_000;

export interface Records {
  /** What the treasury holds now. */
  balance: bigint;
  /** Nothing is known about the time before this. */
  since: number;
  /** Oldest first. */
  list: Movement[];
  /** The agent's own transfers by transaction, and the most that the bridge could keep of each. */
  refills: Map<string, bigint>;
  purse?: string;
  /** What the agent paid for on the web, out of the purse. */
  bought: { at: number; amount: string }[];
}
/** opening + cameIn - refills - toPurse - withdrawn = closing */
export interface Books {
  from: number;
  to: number;
  opening: bigint;
  cameIn: bigint;
  refills: bigint;
  /** Less what came back from it. */
  toPurse: bigint;
  withdrawn: bigint;
  closing: bigint;
  /** At most, and part of `refills`. */
  fees: bigint;
  bought: bigint;
  /** What came in, less what is gone: withdrawals, fees and purchases. Wallets and purse still belong to the owner. */
  result: bigint;
  /** How long the treasury lasts at this pace. Missing when there is no pace to speak of. */
  daysLeft?: number;
}

/** Undefined when nothing is known about this time. */
export function books({ balance, since, list, refills, purse, bought }: Records, from: number, to: number): Books | undefined {
  if (to <= since) return undefined;
  const sum = (some: { amount: string }[]) => some.reduce((all, { amount }) => all + BigInt(amount), 0n);
  const change = (some: Movement[]) => sum(some.filter((m) => !m.out)) - sum(some.filter((m) => m.out));
  const inside = list.filter((m) => m.at >= from && m.at < to), isPurse = (m: Movement) => purse !== undefined && m.other === purse;
  const isRefill = (m: Movement) => m.out && refills.has(m.hash);
  const closing = balance - change(list.filter((m) => m.at >= to));
  const cameIn = sum(inside.filter((m) => !m.out && !isPurse(m)));
  const sent = inside.filter(isRefill), toPurse = -change(inside.filter(isPurse));
  const withdrawn = sum(inside.filter((m) => m.out && !isRefill(m) && !isPurse(m)));
  const start = Math.max(from, since), paid = sum(bought.filter((p) => p.at >= start && p.at < to));
  const fees = sent.reduce((all, m) => all + refills.get(m.hash)!, 0n), days = (to - start) / DAY, used = sum(sent) + toPurse;
  const isNow = !list.some((m) => m.at >= to), left = used > 0n ? Math.floor(Number(closing) / (Number(used) / days)) : Infinity;
  return {
    from: start, to, opening: closing - change(inside), cameIn, refills: sum(sent), toPurse, withdrawn, closing, fees, bought: paid,
    result: cameIn - withdrawn - fees - paid,
    ...(isNow && days >= 3 && left <= 365 && { daysLeft: left }),
  };
}

export const PERIODS = { day: "in the last 24 hours", month: "this month", last: "last month" };
export type Period = keyof typeof PERIODS;

export const isQuiet = (b: Books) => !b.cameIn && !b.refills && !b.toPurse && !b.withdrawn && !b.bought;
const size = (x: bigint) => usd(x < 0n ? -x : x);

/** The books in fixed words. */
export function plainly(b: Books, period: Period): string {
  const when = PERIODS[period];
  if (isQuiet(b)) return `Nothing moved ${when}. The treasury ${period === "last" ? "held" : "holds"} ${usd(b.closing)}.`;
  return [
    b.cameIn ? `${usd(b.cameIn)} came in ${when}.` : `No new money came in ${when}.`,
    b.refills && `Your agent sent ${usd(b.refills)} to your wallets on other chains, at most ${usd(b.fees)} of it for the bridge.`,
    b.toPurse && (b.toPurse > 0n ? `${usd(b.toPurse)} went into the agent's purse.` : `${size(b.toPurse)} came back from the agent's purse.`),
    b.bought && `The agent bought from web services for ${usd(b.bought)}.`,
    b.withdrawn && `${usd(b.withdrawn)} was withdrawn to other addresses.`,
    `The treasury went from ${usd(b.opening)} to ${usd(b.closing)}.`,
    b.result > 0n ? `After costs and withdrawals you are ${usd(b.result)} up, which is profit only if you earned what came in.`
      : b.result < 0n && `Costs and withdrawals were ${size(b.result)} more than what came in.${b.withdrawn ? " What you withdrew to yourself is no loss." : ""}`,
    b.daysLeft !== undefined && `At this pace the treasury lasts about ${b.daysLeft} days.`,
  ].filter(Boolean).join(" ");
}

/** The books for the model. Amounts only: no address and no text from outside. */
export const facts = (b: Books, period: Period) => [
  `Period: ${PERIODS[period]}`,
  `In the treasury at the start: ${usd(b.opening)}`,
  `Came in from outside: ${b.cameIn ? usd(b.cameIn) : "nothing"}`,
  b.refills && `Moved to your wallets on other chains, for your spending there: ${usd(b.refills)}`,
  b.toPurse && `${b.toPurse > 0n ? "Moved to the agent's purse, which pays for web services" : "Came back unspent from the agent's purse"}: ${size(b.toPurse)}`,
  b.withdrawn && `Withdrawn to other addresses, your own or someone else's: ${usd(b.withdrawn)}`,
  `In the treasury at the end: ${usd(b.closing)}`,
  b.fees && `Cost of the bridge: at most ${usd(b.fees)}`,
  b.bought && `Cost of web services: ${usd(b.bought)}`,
  `All costs together: ${b.fees + b.bought ? `at most ${usd(b.fees + b.bought)}` : "none"}`,
  `Came in, less withdrawals and costs: ${b.result < 0n ? "minus " : ""}${size(b.result)}`,
  b.daysLeft !== undefined && `At this pace the treasury lasts about ${b.daysLeft} days`,
].filter(Boolean).join("\n");

const JOB = `You are a friendly accountant. You tell the owner of a small treasury how their money is doing. It holds USDC, a
digital dollar. The owner knows neither accounting nor crypto, so talk to them like to a friend, and call them "you".
Write 3 or 4 short sentences, at most 70 words together, as plain running text without a greeting, a heading or a list.
Begin with the news: is there more or less money, and why. Then the costs, and what to look at next, if anything.
Copy every amount exactly as the books show it. Write no other number, and do no sums of your own.
Only the costs are lost for sure. If money came in, say once and briefly that it is profit only if you earned it. If money
was withdrawn, it is no loss when it went to yourself. Money in the wallets is still yours. Don't mention what is zero,
interest, or what the books can't show. Give no advice about investing.`;

const numbers = (text: string) => (text.match(/\d[\d,]*(\.\d+)?/g) ?? []).map((n) => Number(n.replaceAll(",", "")));
/** Whether every number in `text` is one of `known`. */
export function usesOnly(text: string, known: string) {
  const all = new Set(numbers(known));
  return numbers(text).every((n) => all.has(n));
}

type Ai = { key?: string; model: string; url?: string };
/** The model's words, or undefined when they can't be shown. */
export async function explain(known: string, ai: Ai, tries = 2): Promise<string | undefined> {
  try {
    const model = new ChatOpenRouter({ model: ai.model, apiKey: ai.key, baseURL: ai.url, maxTokens: 4_000, maxRetries: 1 });
    const answer = await model.invoke([["system", JOB], ["human", known]], { signal: AbortSignal.timeout(60_000) });
    const text = answer.text.replace(/[*_#`]/g, "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 1_000) throw new Error("its answer is empty or too long");
    if (!usesOnly(text, known)) throw new Error("it used a number that is not in the books");
    return text;
  } catch (error) {
    // %o, because the text can come from outside and a terminal obeys control characters.
    console.warn("accountant: %o", (error as Error).message);
    return tries > 1 ? explain(known, ai, tries - 1) : undefined;
  }
}

/** By books. Undefined when the model failed at them. */
const written = new Map<string, string | undefined>();
let isBusy = false, next = 0;
/** The model costs money: it is asked once for the same books, and at most every half a minute. */
export function report(known: string, ai: Ai): { text?: string; isWriting: boolean } {
  if (!ai.key) return { isWriting: false };
  if (written.has(known)) return { text: written.get(known), isWriting: false };
  if (!isBusy && Date.now() >= next) {
    isBusy = true;
    void explain(known, ai).then((text) => {
      if (written.size >= 50) written.delete(written.keys().next().value!);
      written.set(known, text);
      isBusy = false;
      next = Date.now() + 30_000;
    });
  }
  return { isWriting: true };
}
