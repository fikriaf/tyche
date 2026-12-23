// The agent's brain. `decide` is pure and has the last word on amounts; the
// optional deep agent can only pick a number inside the range `decide` allows.
// It never sees a key. The contract enforces its own limits on top of both.
import { ChatOpenRouter } from "@langchain/openrouter";
import { createDeepAgent, type DeepAgent } from "deepagents";
import { createMiddleware, modelCallLimitMiddleware, tool } from "langchain";
import { z } from "zod";
import type { Decision, View } from "./rule.ts";
import { USDC } from "./treasury.ts";

export { decide, plan, type Decision, type View } from "./rule.ts";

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
Read the treasury, and the past transfers to judge how fast the money is spent.
Send enough for about a week. With too little history to tell, fill up to the target.
Then call propose_transfer once and stop. You need no files, plans or helpers for this.`;

const TOOLS = new Set(["read_treasury", "read_past_transfers", "propose_transfer"]);
const PAST_STATUSES = new Set(["sending", "burned", "undelivered", "arrived", "failed"]);

export type FallbackReason =
  | "no_key"
  | "cooldown"
  | "degenerate_range"
  | "provider_error"
  | "timeout"
  | "no_decision"
  | "invalid_proposal"
  | "tool_rejected"
  | "call_limit"
  | "internal";

export interface AdviceMeta {
  model: string;
  latencyMs: number;
  modelCalls: number;
  toolCalls: number;
}

export interface Advice {
  amount: bigint;
  why: string;
  by: "ai" | "rule";
  fallbackReason?: FallbackReason;
  meta: AdviceMeta;
}

const toUsdc = (value: unknown): number | null => {
  if (typeof value !== "bigint") return null;
  const amount = Number(value) / Number(USDC);
  return Number.isFinite(amount) ? amount : null;
};

const toUnits = (amount: unknown): bigint | null => {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return null;
  const micro = Math.round(amount * 1_000_000);
  if (!Number.isSafeInteger(micro)) return null;
  return BigInt(micro) * 10n;
};

const cleanWhy = (why: unknown): string | undefined => {
  if (typeof why !== "string") return undefined;
  const text = why
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 200) : undefined;
};

const pastView = (past: Past[]) => {
  if (!Array.isArray(past)) return [];
  return past.flatMap((t) => {
    if (typeof t?.amount !== "bigint" || typeof t.at !== "number" || !Number.isFinite(t.at)) return [];
    if (typeof t.status !== "string" || !PAST_STATUSES.has(t.status)) return [];
    const amount = toUsdc(t.amount);
    const at = new Date(t.at);
    if (amount === null || Number.isNaN(at.getTime())) return [];
    return [{ amount, at: at.toISOString(), status: t.status }];
  });
};

/** Asks a deep agent how much to send. Any problem falls back to the rule's amount. */
export async function advise(
  v: View,
  rule: Extract<Decision, { send: true }>,
  past: Past[],
  ai: {
    key?: string;
    model: string;
    url?: string;
    skipReason?: FallbackReason;
    timeoutMs?: number;
    maxRetries?: number;
    runLimit?: number;
    maxTokens?: number;
  },
): Promise<Advice> {
  const started = Date.now();
  const trace = { modelCalls: 0, toolCalls: 0 };
  const result = (by: "ai" | "rule", amount: bigint, why: string, fallbackReason?: FallbackReason): Advice => {
    const value: Advice = {
      amount, why, by, ...(fallbackReason ? { fallbackReason } : {}),
      meta: { model: ai.model, latencyMs: Date.now() - started, ...trace },
    };
    console.log(JSON.stringify({
      event: "ai.advice", by, amount: String(amount), fallbackReason: fallbackReason ?? null,
      model: ai.model, latencyMs: value.meta.latencyMs, modelCalls: trace.modelCalls, toolCalls: trace.toolCalls,
    }));
    return value;
  };
  if (!ai.key) return result("rule", rule.amount, rule.why, ai.skipReason ?? "no_key");
  if (rule.min >= rule.amount) return result("rule", rule.amount, rule.why, "degenerate_range");

  let chosen: { amount: bigint; why: string } | undefined;
  let refused = false;
  let agent: DeepAgent;
  try {
    if (ai.url) {
      const url = new URL(ai.url);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("bad model URL");
    }
    /**
     * Leaves the model only our own tools, and ends the run when it wants more. Deep
     * agents bring others: helpers that ignore the limit on model calls, and files in
     * memory that can grow until this process dies. Thousands of calls in one answer
     * would keep it busy for minutes, so that no timeout can fire.
     */
    const onlyOurs = createMiddleware({
      name: "OnlyOurs",
      async wrapModelCall(request, handler) {
        trace.modelCalls += 1;
        const answer = await handler({ ...request, tools: request.tools.filter((t) => TOOLS.has(String(t.name))) });
        const uses = answer.tool_calls ?? [];
        trace.toolCalls += uses.length;
        if (uses.length > 20 || uses.some((use) => !TOOLS.has(use.name))) throw new Error("it asked for more than it may use");
        return answer;
      },
    });
    agent = createDeepAgent({
      model: new ChatOpenRouter({
        model: ai.model, apiKey: ai.key, baseURL: ai.url,
        maxTokens: ai.maxTokens ?? 4_000, maxRetries: ai.maxRetries ?? 1,
      }),
      systemPrompt: JOB,
      middleware: [modelCallLimitMiddleware({ runLimit: ai.runLimit ?? 8 }), onlyOurs],
      tools: [
        tool(
          () => JSON.stringify({
            base_wallet: toUsdc(v.remote), on_its_way: toUsdc(v.inFlight), floor: toUsdc(v.floor), target: toUsdc(v.target),
            treasury: toUsdc(v.treasury), bridge_fee: toUsdc(v.fee),
            outside_stellar: toUsdc(v.usage.exposure), outside_limit: toUsdc(v.policy.max_exposure),
            sent_today: toUsdc(v.usage.sent_today), daily_limit: toUsdc(v.policy.per_day),
            least_you_may_send: toUsdc(rule.min), most_you_may_send: toUsdc(rule.amount),
          }),
          { name: "read_treasury", description: "Balances, limits and the range you may send, in USDC.", schema: z.object({}) },
        ),
        tool(
          () => JSON.stringify(pastView(past)),
          { name: "read_past_transfers", description: "Earlier transfers to the Base wallet, oldest first.", schema: z.object({}) },
        ),
        tool(
          ({ amount, why }: { amount: number; why: string }) => {
            const units = toUnits(amount);
            if (units === null || units < rule.min || units > rule.amount) {
              refused = true;
              return `Refused. Send between ${toUsdc(rule.min)} and ${toUsdc(rule.amount)} USDC.`;
            }
            const reason = cleanWhy(why);
            if (!reason) {
              refused = true;
              return "Refused. Give one short sentence saying why.";
            }
            chosen ??= { amount: units, why: reason };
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
  } catch (error) {
    console.warn("Deep agent could not start: %o", (error as Error).message);
    return result("rule", rule.amount, rule.why, "internal");
  }
  try {
    await agent.invoke(
      { messages: [{ role: "user", content: "The Base wallet is below its floor. Decide how much to send." }] },
      { signal: AbortSignal.timeout(ai.timeoutMs ?? 60_000) },
  const agent = createDeepAgent({
    model: new ChatOpenRouter({ model: ai.model, apiKey: ai.key, baseURL: ai.url, maxTokens: 4_000, maxRetries: 1 }),
    systemPrompt: job(v.name),
    middleware: [modelCallLimitMiddleware({ runLimit: 8 }), onlyOurs],
    tools: [
      tool(
        () => JSON.stringify({
          wallet: number(v.remote), on_its_way: number(v.inFlight), floor: number(v.floor), target: number(v.target),
          treasury: number(v.treasury), bridge_fee: number(v.fee),
          outside_stellar: number(v.usage.exposure), outside_limit: number(v.policy.max_exposure),
          sent_today: number(v.usage.sent_today), daily_limit: number(v.policy.per_day),
          least_you_may_send: number(rule.min), most_you_may_send: number(rule.amount),
        }),
        { name: "read_treasury", description: "Balances, limits and the range you may send, in USDC.", schema: z.object({}) },
      ),
      tool(
        () => JSON.stringify(past.map((t) => ({ amount: number(t.amount), at: new Date(t.at).toISOString(), status: t.status }))),
        { name: "read_past_transfers", description: "Earlier transfers to this wallet, oldest first.", schema: z.object({}) },
      ),
      tool(
        ({ amount, why }: { amount: number; why: string }) => {
          const units = BigInt(Math.round(amount * 1_000_000)) * 10n;
          if (units < rule.min || units > rule.amount)
            return `Refused. Send between ${number(rule.min)} and ${number(rule.amount)} USDC.`;
          chosen ??= { amount: units, why: why.slice(0, 200) };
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
  try {
    await agent.invoke(
      { messages: [{ role: "user", content: "The wallet is below its floor. Decide how much to send." }] },
      { signal: AbortSignal.timeout(60_000) },
    );
    if (!chosen) throw new Error("it stopped without a decision");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason: FallbackReason = /asked for more than it may use/i.test(message)
      ? "tool_rejected"
      : (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) || /timeout|timed out|aborted/i.test(message)
        ? "timeout"
        : /model call limit|call limit/i.test(message)
          ? "call_limit"
          : /stopped without a decision/i.test(message)
            ? refused ? "invalid_proposal" : "no_decision"
            : "provider_error";
    // %o escapes control characters: the text can come from outside, and a terminal obeys them.
    if (!chosen) console.warn("Deep agent failed (%s): %o", reason, message);
    if (!chosen) return result("rule", rule.amount, rule.why, reason);
  }
  return chosen ? result("ai", chosen.amount, chosen.why) : result("rule", rule.amount, rule.why, refused ? "invalid_proposal" : "no_decision");
}
