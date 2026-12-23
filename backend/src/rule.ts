// The agent's fixed rule. On its own, so that the documentation can run it in a
// browser without the packages that the deep agent needs.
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
