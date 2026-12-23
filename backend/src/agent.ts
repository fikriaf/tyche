// The agent's brain. `decide` is pure and has the last word on amounts; the
// optional AI model can only pick a number inside the range `decide` allows.
// The contract enforces its own limits on top of both.
import { USDC, type Policy } from "./treasury.ts";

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
  | { send: false; blocked: boolean; why: string };

const lowest = (...xs: bigint[]) => xs.reduce((a, b) => (b < a ? b : a));
export const usd = (x: bigint) => {
  const cents = (x < 0n ? -x : x) / (USDC / 100n);
  return `${x < 0n ? "-" : ""}${(cents / 100n).toLocaleString("en-US")}.${String(cents % 100n).padStart(2, "0")} USDC`;
};

export function decide(v: View): Decision {
  const wait = (why: string, blocked = false): Decision => ({ send: false, blocked, why });
  const have = v.remote + v.inFlight;
  if (have >= v.floor) return wait(`Base has ${usd(have)}, above the ${usd(v.floor)} floor`);
  if (v.frozen) return wait("The owner froze transfers", true);
  if (!v.approved) return wait("The Base wallet is not approved by the owner", true);
  if (v.fee > v.policy.max_fee) return wait(`The bridge fee ${usd(v.fee)} is over the limit`, true);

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
  if (amount < dust) return wait(`Base needs money but ${cause} leaves only ${usd(most < 0n ? 0n : most)}`, true);

  const toFloor = lowest(amount, ((v.floor - have + v.fee) / 10n + 1n) * 10n);
  return {
    send: true,
    min: toFloor > dust ? toFloor : dust,
    amount,
    why: `Base has ${usd(have)}, below the ${usd(v.floor)} floor${amount < want ? `; capped by ${cause}` : ""}`,
  };
}

/** Asks a model how much to send. Any problem falls back to the rule's amount. */
export async function advise(
  v: View,
  rule: Extract<Decision, { send: true }>,
  ai: { key?: string; model: string; fetch?: typeof fetch },
): Promise<{ amount: bigint; why: string; by: "ai" | "rule" }> {
  const fallback = { amount: rule.amount, why: rule.why, by: "rule" as const };
  if (!ai.key || rule.min >= rule.amount) return fallback;
  try {
    const res = await (ai.fetch ?? fetch)("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${ai.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: ai.model,
        max_tokens: 200,
        messages: [
          {
            role: "system",
            content:
              "You decide how much USDC a treasury sends to its wallet on Base. Money on Base is not quantum-safe, " +
              "so send enough to keep working but no more than needed. Reply with only JSON: " +
              '{"amount": <USDC number>, "why": "<one short sentence>"}',
          },
          {
            role: "user",
            content: JSON.stringify({
              base_balance: usd(v.remote + v.inFlight),
              floor: usd(v.floor),
              target: usd(v.target),
              treasury_balance: usd(v.treasury),
              already_exposed: usd(v.usage.exposure),
              exposure_limit: usd(v.policy.max_exposure),
              min_amount: usd(rule.min),
              max_amount: usd(rule.amount),
            }),
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`model returned ${res.status}`);
    const text: string = (await res.json()).choices[0].message.content;
    const answer = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    const amount = BigInt(Math.round(Number(answer.amount) * 1_000_000)) * 10n;
    if (amount < rule.min || amount > rule.amount) throw new Error("model answered outside the allowed range");
    return { amount, why: String(answer.why).slice(0, 200), by: "ai" };
  } catch (error) {
    console.warn("AI advice ignored:", (error as Error).message);
    return fallback;
  }
}
