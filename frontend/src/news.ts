// What the agent is doing and why, in plain words. The Agent card and the chat both read it from here.
import { usd } from "../../backend/src/treasury.ts";
import { amount, exact, onItsWay, units, type Live } from "./treasury.ts";

/** The server says "exposure" and "floor". This page says "outside at once" and just the amount. */
export const friendly = (why: string) => why
  .replace("the exposure limit", OUTSIDE)
  .replace(/the ([\d.,]+ USDC) floor/, "$1");
export const OUTSIDE = "the limit for money outside at once";
const OLD_KEY = "a key your treasury does not accept", FEE = "a high bridge fee";
/** What keeps the agent from sending a refill, in the words of friendly(). */
export const blockedBy = ({ thought, status, approved }: Live) =>
  status.frozen || !approved ? undefined
    : /^The treasury does not accept this server's agent key/.test(thought) ? OLD_KEY
    : /^The bridge fee .+ is over the limit/.test(thought) ? FEE
    : friendly(thought).match(/^Base needs money but (.+) leaves only/)?.[1];
/** The last look failed, such as when a network did not answer. The agent looks again by itself. */
export const isRetrying = ({ thought }: Pick<Live, "thought">) => thought.startsWith("Could not act");

/** Someone else used the agent's key. The server's words, until the owner has unfrozen transfers. */
export const alarm = ({ thought }: Pick<Live, "thought">) =>
  /^(Someone else used the agent's key|The agent has a new key, so the stolen one)/.test(thought) ? thought : undefined;

export function agentNews(state: Live) {
  const { thought, approved, transfers, status: { frozen } } = state;
  const floor = units(state.floor), remote = units(state.remote), coming = onItsWay(state), empty = !units(state.balance);
  const left = remote + coming - floor;
  const blocked = blockedBy(state);
  // The agent looks every few seconds, so its last words can be older than the owner's last action.
  const stale = /^(Waiting for a treasury|The owner froze|The Base wallet is not approved|Transfers are frozen)/.test(thought);
  return {
    blocked,
    last: transfers.find((t) => t.status !== "failed"),
    says: alarm(state) ? `${alarm(state)}.`
      : /^Circle did not deliver/.test(thought) ? `${thought}.`
      : frozen ? "Stopped while transfers are frozen."
      : !approved ? "Waiting for an approved wallet."
      : coming ? `Sending ${usd(coming)} to Base.`
      : empty ? "Your treasury is empty. Add USDC and the agent can start."
      : stale ? "Checking the Base wallet."
      : blocked === "the treasury balance" ? "Your treasury is almost empty. Add USDC for the next refill."
      : blocked ? `Refills are stopped by ${blocked}.`
      : isRetrying(state) ? "The last check failed. Trying again."
      : /above the .+ floor$/.test(thought) ? "Your Base wallet has enough for now."
      : friendly(thought),
    next: frozen ? "After you unfreeze transfers"
      : !approved ? "After you approve your Base wallet"
      : empty || blocked === "the treasury balance" ? "After you add USDC"
      : blocked === OLD_KEY ? "After you change the agent's key"
      : blocked === FEE ? "When the bridge fee drops"
      : blocked === "today's limit" ? "After midnight UTC, or when you raise the daily limit"
      : blocked === OUTSIDE ? "After you record spent money, or raise the limit"
      : blocked === "the per-transfer limit" ? "After you raise the limit per transfer"
      : state.remote === null ? `When Base drops below ${usd(floor)}`
      : left < 0n ? "As soon as the agent can"
      : left > 0n ? `After another ${usd(left)} is spent`
      : "The next time you spend",
  };
}

// ---------- the chat ----------

const moment = (at: number) => new Date(at).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
type Topic = { ask: string; about: RegExp; answer: (state: Live, gone: bigint) => string };

/** Questions the chat can answer from the numbers on screen. It only reads: nothing here signs or sends. */
export const TOPICS: Topic[] = [
  {
    ask: "How do I stop the agent?",
    about: /stop|freeze|pause|halt|block|hacked|stolen|berhenti|bekukan|matikan/i,
    answer: ({ status }) => status.frozen
      ? "Transfers are frozen already, so I send nothing. Press Unfreeze transfers at the top of the page to start again."
      : "Press Freeze transfers at the top of the page. I stop at once, and you can still withdraw. I can't press it for you, because I only answer questions.",
  },
  {
    ask: "Why was the last refill sent?",
    about: /why|last|reason|kenapa|mengapa|terakhir|alasan/i,
    answer: (state) => {
      const { last } = agentNews(state);
      return last
        ? `I sent ${usd(units(last.amount))} on ${moment(last.at)}. ${last.by === "ai"
          ? `The AI model picked the amount, inside your limits. It wrote: "${last.why}"`
          : `A fixed rule picked the amount, inside your limits. The reason: ${friendly(last.why)}.`}`
        : "I haven't sent a refill yet.";
    },
  },
  {
    ask: "When is the next refill?",
    about: /when|next|refill|top.?up|kapan|berikut|isi/i,
    answer: (state) => {
      const { says, next } = agentNews(state);
      return `${says} Next refill: ${next[0].toLowerCase()}${next.slice(1)}.`;
    },
  },
  {
    ask: "How much can you still send today?",
    about: /limit|today|left|still|allow|max|batas|sisa|hari ini/i,
    answer: ({ status: { policy, usage } }) => {
      const spare = (limit: string, used: string) => { const n = units(limit) - units(used); return n > 0n ? n : 0n; };
      return `Up to ${usd(spare(policy.per_day, usage.sent_today))} more today, and never over ${usd(units(policy.per_transfer))} at a time. ` +
        `The limit for money outside at once has ${usd(spare(policy.max_exposure, usage.exposure))} left. The contract checks all three, so I can't go around them.`;
    },
  },
  {
    ask: "How much money do I have?",
    about: /balance|how much|money|have|saldo|berapa|uang/i,
    answer: (state, gone) => {
      const coming = onItsWay(state);
      return `${exact(units(state.balance))} in your treasury and ${state.remote == null ? "an amount I can't read right now" : `${amount(units(state.remote))} USDC`} in your Base wallet.` +
        (coming ? ` ${usd(coming)} is on its way.` : "") +
        (gone ? ` ${exact(gone)} has left your Base wallet and is not recorded yet.` : "");
    },
  },
];
const UNKNOWN = "I'm a rules-based helper, so I can't answer that. I know about refills, limits and balances. Try one of these questions:";
export function answer(question: string, state: Live, gone: bigint) {
  return (TOPICS.find(({ ask }) => ask === question) ?? TOPICS.find(({ about }) => about.test(question)))?.answer(state, gone);
}
export const LOST = UNKNOWN;
