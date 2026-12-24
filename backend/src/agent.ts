// The agent's brain. `decide` is pure and has the last word on amounts; the
// optional deep agent can only pick a number inside the range `decide` allows.
// It never sees a key. The contract enforces its own limits on top of both.
import { ChatOpenRouter } from "@langchain/openrouter";
import { createDeepAgent } from "deepagents";
import { createMiddleware, modelCallLimitMiddleware, tool } from "langchain";
import { z } from "zod";
import type { Decision, Fallback, View } from "./rule.ts";
import { USDC } from "./treasury.ts";

export { decide, plan, type Decision, type Fallback, type View } from "./rule.ts";

/** About a minute, in ledgers: two answers can come from two servers, and one of them can be behind. */
export const LAG = 12;

/**
 * What became of a transfer. The treasury counts the ones that landed, so it
 * knows better than an RPC that has forgotten the transaction, and also when
 * someone else submitted it first. Until it expires it can still land.
 * That its number is used does not say it was ours: see `whose`.
 */
export function fate(
  t: { sequence: number; validUntil: number }, confirmed: boolean, landed: bigint, ledger: number,
): "burned" | "sending" | "failed" {
  if (confirmed || landed > BigInt(t.sequence)) return "burned";
  return ledger > t.validUntil + LAG ? "failed" : "sending";
}

/**
 * Who sent what left the treasury `since` the last check. `signed` is what this server wrote down for the next
 * number before sending it, `landed` what the chain shows there. The number alone proves nothing: a thief with
 * our key can take the one we were about to use.
 */
export function whose(
  signed: { terms: string; amount: string }[], since: { transfers: number; amount: bigint },
  landed: { terms?: string; forgotten?: boolean } = {},
): "ours" | "theirs" | "unknown" {
  // We send one at a time, and the treasury never loses its count and sum, whatever the RPC forgets.
  if (since.transfers !== 1 || !signed.some((t) => BigInt(t.amount) === since.amount)) return "theirs";
  if (landed.terms) return signed.some((t) => t.terms === landed.terms) ? "ours" : "theirs";
  // An RPC that is behind shows it soon. One that has forgotten it never will, so count and sum have to do.
  return landed.forgotten ? "ours" : "unknown";
}

/** What the model may know about earlier transfers. */
export interface Past {
  amount: bigint;
  at: number;
  status: string;
}

const job = (chain: string) => `You keep a wallet on ${chain} supplied with USDC from a treasury on Stellar.
Money there is not quantum-safe, so send enough to keep working but no more than needed.
Call read_treasury first, before proposing. It includes the current time and spend over the last 7 and 30 days.
Use that context and the past transfers to judge how fast the money is spent.
Send enough for about a week. With too little history to tell, fill up to the target.
Then call propose_transfer once and stop. You need no files, plans or helpers for this.`;

/** Bump when the wording of the job or tool descriptions changes, so stored decisions can be reproduced. */
export const PROMPT_VERSION = "v2-weekly-context";

const TOOLS = new Set(["read_treasury", "read_past_transfers", "propose_transfer"]);

const PAST_STATUSES = new Set(["sending", "burned", "undelivered", "arrived", "failed"]);
const DAY_MS = 86_400_000;

/** Aggregates for the model, computed from server-owned history and one clock reading. */
export function historySummary(past: Past[], now = Date.now()) {
  const valid = past.flatMap((t) => {
    if (typeof t?.amount !== "bigint" || typeof t.at !== "number" || !Number.isFinite(t.at)) return [];
    if (typeof t.status !== "string" || !PAST_STATUSES.has(t.status)) return [];
    const at = new Date(t.at);
    if (Number.isNaN(at.getTime())) return [];
    const amount = Number(t.amount) / Number(USDC);
    if (!Number.isFinite(amount)) return [];
    return [{ amount, at: t.at, status: t.status }];
  }).filter((t) => t.at <= now);
  const inWindow = (days: number) => valid
    .filter((t) => t.status === "arrived" && t.at >= now - days * DAY_MS)
    .reduce((sum, t) => sum + t.amount, 0);
  const oldest = valid.length ? Math.min(...valid.map((t) => t.at)) : null;
  const latest = valid.length ? Math.max(...valid.map((t) => t.at)) : null;
  return {
    now: new Date(now).toISOString(),
    history_days: oldest === null ? 0 : Number(((now - oldest) / DAY_MS).toFixed(2)),
    spent_last_7d: Number(inWindow(7).toFixed(6)),
    spent_last_30d: Number(inWindow(30).toFixed(6)),
    last_transfer_at: latest === null ? null : new Date(latest).toISOString(),
    transfer_count: valid.length,
  };
}

const pastView = (past: Past[]) => {
  if (!Array.isArray(past)) return [];
  return past.flatMap((t) => {
    if (typeof t?.amount !== "bigint" || typeof t.at !== "number" || !Number.isFinite(t.at)) return [];
    if (typeof t.status !== "string" || !PAST_STATUSES.has(t.status)) return [];
    const at = new Date(t.at);
    if (Number.isNaN(at.getTime())) return [];
    const amount = Number(t.amount) / Number(USDC);
    if (!Number.isFinite(amount)) return [];
    return [{ amount, at: at.toISOString(), status: t.status }];
  }).slice(-20);
};

/** A model, and what it may cost in time and money. */
export interface Ai {
  key?: string;
  model: string;
  url?: string;
  /** For one decision or one text, with everything it takes. */
  timeoutMs: number;
  maxRetries: number;
  /** Answers it may give for one decision. */
  maxCalls: number;
  /** The length of one answer. */
  maxTokens: number;
}
export const open = (ai: Ai) =>
  new ChatOpenRouter({ model: ai.model, apiKey: ai.key, baseURL: ai.url, maxTokens: ai.maxTokens, maxRetries: ai.maxRetries });

/**
 * A model's words, fit for the page: one line, without characters that hide or reorder text. Undefined when nothing is
 * left, or when they name a site: whoever answers for the model must not send the owner anywhere.
 */
export function plain(words: string): string | undefined {
  // Colors for a terminal go whole, or their letters would stay.
  const text = words.replace(/\x1b\[[\d;?]*[a-z]/gi, "").replace(/\p{C}+/gu, " ").replace(/\s+/g, " ").trim();
  return text && !/:\/\/|\bwww\.|[a-z\d-]\.[a-z]{2,}/i.test(text) ? text : undefined;
}

export interface Advice {
  amount: bigint;
  why: string;
  by: "ai" | "rule";
  fallbackReason?: Fallback;
  latencyMs: number;
  modelCalls: number;
  toolCalls: number;
}

/** Asks a deep agent how much to send. Any problem falls back to the rule's amount. */
export async function advise(
  v: View,
  rule: Extract<Decision, { send: true }>,
  past: Past[],
  ai: Ai,
  /** The last transfer did not get through. Models cost money, so the rule decides until one does. */
  isResting = false,
  /** Clock used for the weekly summary. Tests pin it; production takes one reading per decision. */
  now = Date.now(),
): Promise<Advice> {
  const start = Date.now();
  let modelCalls = 0, toolCalls = 0, isRefused = false, isGreedy = false;
  let chosen: { amount: bigint; why: string } | undefined;
  const answer = (fallbackReason?: Fallback): Advice => ({
    ...(chosen ? { ...chosen, by: "ai" } : { amount: rule.amount, why: rule.why, by: "rule", fallbackReason }),
    latencyMs: Date.now() - start, modelCalls, toolCalls,
  });
  if (!ai.key) return answer("no_key");
  if (isResting) return answer("cooldown");
  if (rule.min >= rule.amount) return answer("degenerate_range");

  const number = (x: bigint) => Number(x) / Number(USDC);
  /**
   * Leaves the model only our own tools, and ends the run when it wants more. Deep
   * agents bring others: helpers that ignore the limit on model calls, and files in
   * memory that can grow until this process dies. Thousands of calls in one answer
   * would keep it busy for minutes, so that no timeout can fire.
   */
  const onlyOurs = createMiddleware({
    name: "OnlyOurs",
    async wrapModelCall(request, handler) {
      modelCalls++;
      const reply = await handler({ ...request, tools: request.tools.filter((t) => TOOLS.has(String(t.name))) });
      const uses = reply.tool_calls ?? [];
      toolCalls += uses.length;
      isGreedy = uses.length > 20 || uses.some((use) => !TOOLS.has(use.name));
      if (isGreedy) throw new Error("it asked for more than it may use");
      return reply;
    },
  });
  const refuse = (text: string) => {
    isRefused = true;
    return `Refused. ${text}`;
  };
  const limit = AbortSignal.timeout(ai.timeoutMs);
  try {
    const agent = createDeepAgent({
      model: open(ai),
      systemPrompt: job(v.name),
      middleware: [modelCallLimitMiddleware({ runLimit: ai.maxCalls }), onlyOurs],
      tools: [
        tool(
          () => JSON.stringify({
            wallet: number(v.remote), on_its_way: number(v.inFlight), floor: number(v.floor), target: number(v.target),
            treasury: number(v.treasury), bridge_fee: number(v.fee),
            outside_stellar: number(v.usage.exposure), outside_limit: number(v.policy.max_exposure),
            sent_today: number(v.usage.sent_today), daily_limit: number(v.policy.per_day),
            least_you_may_send: number(rule.min), most_you_may_send: number(rule.amount),
            ...historySummary(past, now),
          }),
          { name: "read_treasury", description: "Balances, limits, spend history and the range you may send, in USDC.", schema: z.object({}) },
        ),
        tool(
          () => JSON.stringify(pastView(past)),
          { name: "read_past_transfers", description: "Earlier transfers to this wallet, oldest first.", schema: z.object({}) },
        ),
        tool(
          ({ amount, why }: { amount: number; why: string }) => {
            const units = BigInt(Math.round(amount * 1_000_000)) * 10n, reason = plain(why);
            if (units < rule.min || units > rule.amount) return refuse(`Send between ${number(rule.min)} and ${number(rule.amount)} USDC.`);
            if (!reason) return refuse("Say why in one plain sentence, without links.");
            chosen ??= { amount: units, why: reason.slice(0, 200) };
            return "Accepted. You are done.";
          },
          {
            name: "propose_transfer",
            description: "Your decision: how much USDC to send now, and why in one sentence of at most 25 words.",
            schema: z.object({ amount: z.number(), why: z.string() }),
          },
        ),
      ],
    });
    await agent.invoke({ messages: [{ role: "user", content: "The wallet is below its floor. Decide how much to send." }] }, { signal: limit });
  } catch (error) {
    if (chosen) return answer();
    // %o escapes control characters: the text can come from outside, and a terminal obeys them.
    console.warn("Deep agent failed: %o", (error as Error).message);
    // Told by what happened here, not by that text: a server can write anything into it.
    return answer(limit.aborted ? "timeout" : isGreedy ? "tool_rejected" : "provider_error");
  }
  return answer(chosen ? undefined : isRefused ? "invalid_proposal" : modelCalls >= ai.maxCalls ? "call_limit" : "no_decision");
}
