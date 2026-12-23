// The agent's fixed rule. On its own, so that the documentation can run it in a
// browser without the packages that the deep agent needs.
import { USDC, usd, type Policy } from "./treasury.ts";

export interface View {
  /** The chain. */
  name: string;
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
  /** Why nothing can arrive there now. */
  trouble?: string;
}

export type Decision =
  | { send: true; min: bigint; amount: bigint; why: string }
  | { send: false; why: string };

/** Why the rule chose the amount. For the first three, the model was not asked. */
export type Fallback =
  | "no_key" | "cooldown" | "degenerate_range"
  | "provider_error" | "timeout" | "tool_rejected" | "call_limit" | "invalid_proposal" | "no_decision";

type Room = [cause: string, most: bigint];
const least = (room: Room[]) => room.reduce((a, b) => (b[1] < a[1] ? b : a));
/** What all wallets together may still get. */
const shared = (v: View) => least([
  ["today's limit", v.policy.per_day - v.usage.sent_today],
  ["the exposure limit", v.policy.max_exposure - v.usage.exposure],
  ["the treasury balance", v.treasury],
]);
const lowest = (...xs: bigint[]) => xs.reduce((a, b) => (b < a ? b : a));

/** `share` is what the other wallets leave of the limits. */
export function decide(v: View, share?: bigint): Decision {
  const wait = (why: string): Decision => ({ send: false, why });
  const have = v.remote + v.inFlight;
  if (have >= v.floor) return wait(`${v.name} has ${usd(have)}, above the ${usd(v.floor)} floor`);
  if (v.frozen) return wait("Transfers are frozen");
  if (!v.approved) return wait(`The ${v.name} wallet is not approved by the owner`);
  if (v.trouble) return wait(v.trouble);
  if (v.fee > v.policy.max_fee) return wait(`The bridge fee ${usd(v.fee)} is over the limit`);

  const room: Room[] = [["the per-transfer limit", v.policy.per_transfer], shared(v)];
  if (share !== undefined) {
    const [cause] = shared(v);
    room.push([`its share of ${cause}`, share]);
  }
  const [cause, most] = least(room);
  const want = v.target - have + v.fee;
  // CCTP moves 6 decimals; Stellar USDC has 7.
  const amount = (lowest(want, most) / 10n) * 10n;
  // Dust would mostly pay fees.
  const dust = v.fee * 10n > USDC ? v.fee * 10n : USDC;
  if (amount < dust) return wait(`${v.name} needs money but ${cause} leaves only ${usd(most < 0n ? 0n : most)}`);

  const toFloor = lowest(amount, ((v.floor - have + v.fee) / 10n + 1n) * 10n);
  return {
    send: true,
    min: toFloor > dust ? toFloor : dust,
    amount,
    why: `${v.name} has ${usd(have)}, below the ${usd(v.floor)} floor${amount < want ? `; capped by ${cause}` : ""}`,
  };
}

/**
 * What to do for every wallet, the emptiest one that needs money first. The limits count all chains together. When they
 * can't fill every wallet, each may only take enough to get as full as the others, compared with its own target.
 */
export function plan(views: View[]): { view: View; rule: Decision }[] {
  const have = (v: View) => v.remote + v.inFlight;
  const isShort = (v: View) => have(v) < v.floor && have(v) < v.target;
  const sorted = [...views].sort((a, b) => Number(isShort(b)) - Number(isShort(a)) || Number(have(a) * b.target - have(b) * a.target));
  const needy = sorted.filter((v) => isShort(v) && v.approved && !v.trouble && v.fee <= v.policy.max_fee);
  const shares = new Map<View, bigint>();
  if (needy.length > 1) {
    // Raise the emptiest to the next one's level, then both, and so on, until the room is used up.
    let level = shared(needy[0])[1], targets = 0n;
    if (level < 0n) level = 0n;
    for (const [i, v] of needy.entries()) {
      level += have(v) - v.fee;
      targets += v.target;
      const next = needy[i + 1];
      if (next && level * next.target > have(next) * targets) continue;
      if (level < targets) for (const [j, w] of needy.entries()) shares.set(w, j > i ? 0n : (level * w.target) / targets - have(w) + w.fee);
      break;
    }
  }
  return sorted.map((view) => ({ view, rule: decide(view, shares.get(view)) }));
}
