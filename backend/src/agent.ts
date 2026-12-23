// The agent's brain. `decide` is pure and has the last word on amounts; the
// optional deep agent can only pick a number inside the range `decide` allows.
// It never sees a key. The contract enforces its own limits on top of both.
import { ChatOpenRouter } from "@langchain/openrouter";
import { createDeepAgent } from "deepagents";
import { createMiddleware, modelCallLimitMiddleware, tool } from "langchain";
import { z } from "zod";
import { USDC, usd, type Policy } from "./treasury.ts";

export interface View {
  floor: bigint;
  target: bigint;
  /** What the wallet on the other chain holds now. */
  remote: bigint;
  /** Burned here, not minted there yet. */
  inFlight: bigint;
  treasury: bigint;
  fee: bigint;
  policy: Policy;
  usage: { sent_today: bigint; exposure: bigint };
  frozen: boolean;
  approved: boolean;
}

export type Decision =
  | { send: true; min: bigint; amount: bigint; why: string }
  | { send: false; why: string };

const lowest = (...xs: bigint[]) => xs.reduce((a, b) => (b < a ? b : a));

export function decide(v: View): Decision {
  const wait = (why: string): Decision => ({ send: false, why });
  const have = v.remote + v.inFlight;
  if (have >= v.floor) return wait(`Base has ${usd(have)}, above the ${usd(v.floor)} floor`);
  if (v.frozen) return wait("Transfers are frozen");
  if (!v.approved) return wait("The Base wallet is not approved by the owner");
  if (v.fee > v.policy.max_fee) return wait(`The bridge fee ${usd(v.fee)} is over the limit`);

  const room: [string, bigint][] = [
    ["the per-transfer limit", v.policy.per_transfer],
    ["today's limit", v.policy.per_day - v.usage.sent_today],
    ["the exposure limit", v.policy.max_exposure - v.usage.exposure],
    ["the treasury balance", v.treasury],
  ];
  const [cause, most] = room.reduce((a, b) => (b[1] < a[1] ? b : a));
  const want = v.target - have + v.fee;
  // CCTP moves 6 decimals; Stellar USDC has 7.
  const amount = (lowest(want, most) / 10n) * 10n;
  // Dust would mostly pay fees.
  const dust = v.fee * 10n > USDC ? v.fee * 10n : USDC;
  if (amount < dust) return wait(`Base needs money but ${cause} leaves only ${usd(most < 0n ? 0n : most)}`);

  const toFloor = lowest(amount, ((v.floor - have + v.fee) / 10n + 1n) * 10n);
  return {
    send: true,
    min: toFloor > dust ? toFloor : dust,
    amount,
    why: `Base has ${usd(have)}, below the ${usd(v.floor)} floor${amount < want ? `; capped by ${cause}` : ""}`,
  };
}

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

const JOB = `You keep a wallet on Base supplied with USDC from a treasury on Stellar.
Money on Base is not quantum-safe, so send enough to keep working but no more than needed.
Read the treasury, and the past transfers to judge how fast the money is spent.
Send enough for about a week. With too little history to tell, fill up to the target.
Then call propose_transfer once and stop. You need no files, plans or helpers for this.`;

const TOOLS = new Set(["read_treasury", "read_past_transfers", "propose_transfer"]);

/**
 * Leaves the model only our own tools, and ends the run when it wants more. Deep
 * agents bring others: helpers that ignore the limit on model calls, and files in
 * memory that can grow until this process dies. Thousands of calls in one answer
 * would keep it busy for minutes, so that no timeout can fire.
 */
const onlyOurs = createMiddleware({
  name: "OnlyOurs",
  async wrapModelCall(request, handler) {
    const answer = await handler({ ...request, tools: request.tools.filter((t) => TOOLS.has(String(t.name))) });
    const uses = answer.tool_calls ?? [];
    if (uses.length > 20 || uses.some((use) => !TOOLS.has(use.name))) throw new Error("it asked for more than it may use");
    return answer;
  },
});

/** Asks a deep agent how much to send. Any problem falls back to the rule's amount. */
export async function advise(
  v: View,
  rule: Extract<Decision, { send: true }>,
  past: Past[],
  ai: { key?: string; model: string; url?: string },
): Promise<{ amount: bigint; why: string; by: "ai" | "rule" }> {
  const fallback = { amount: rule.amount, why: rule.why, by: "rule" as const };
  if (!ai.key || rule.min >= rule.amount) return fallback;
  const number = (x: bigint) => Number(x) / Number(USDC);
  let chosen: { amount: bigint; why: string } | undefined;
  const agent = createDeepAgent({
    model: new ChatOpenRouter({ model: ai.model, apiKey: ai.key, baseURL: ai.url, maxTokens: 4_000, maxRetries: 1 }),
    systemPrompt: JOB,
    middleware: [modelCallLimitMiddleware({ runLimit: 8 }), onlyOurs],
    tools: [
      tool(
        () => JSON.stringify({
          base_wallet: number(v.remote), on_its_way: number(v.inFlight), floor: number(v.floor), target: number(v.target),
          treasury: number(v.treasury), bridge_fee: number(v.fee),
          outside_stellar: number(v.usage.exposure), outside_limit: number(v.policy.max_exposure),
          sent_today: number(v.usage.sent_today), daily_limit: number(v.policy.per_day),
          least_you_may_send: number(rule.min), most_you_may_send: number(rule.amount),
        }),
        { name: "read_treasury", description: "Balances, limits and the range you may send, in USDC.", schema: z.object({}) },
      ),
      tool(
        () => JSON.stringify(past.map((t) => ({ amount: number(t.amount), at: new Date(t.at).toISOString(), status: t.status }))),
        { name: "read_past_transfers", description: "Earlier transfers to the Base wallet, oldest first.", schema: z.object({}) },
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
      { messages: [{ role: "user", content: "The Base wallet is below its floor. Decide how much to send." }] },
      { signal: AbortSignal.timeout(60_000) },
    );
    if (!chosen) throw new Error("it stopped without a decision");
  } catch (error) {
    // %o escapes control characters: the text can come from outside, and a terminal obeys them.
    if (!chosen) console.warn("Deep agent failed: %o", (error as Error).message);
  }
  return chosen ? { ...chosen, by: "ai" } : fallback;
}
