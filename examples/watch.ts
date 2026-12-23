// Prints each refill as it moves, and why the agent acts or waits. Needs your password, and no key.
//   TYCHE_NAME=... TYCHE_PASSWORD=... node examples/watch.ts
import { withPassword } from "./session.ts";

const url = process.env.TYCHE_URL ?? "http://127.0.0.1:4000";
const seen = new Map<string, string>();
let last = "";
let session: { cookie: string } | undefined;

const say = (...words: string[]) => console.log(new Date().toLocaleTimeString(), ...words);

while (true) {
  try {
    session ??= await withPassword(url);
    const answer = await fetch(`${url}/api/state`, { headers: session });
    const state = await answer.json();
    if (answer.status === 401) session = undefined; // ended, so sign in again next time
    if (!answer.ok) throw new Error(state.error);
    for (const { hash, status, amount } of state.transfers.toReversed()) {
      if (seen.get(hash) !== status) say(status, `${Number(amount) / 1e7} USDC`, hash);
      seen.set(hash, status);
    }
    if (state.thought !== last) say("agent:", (last = state.thought));
  } catch (error) {
    say("no answer:", (error as Error).message);
  }
  await new Promise((done) => setTimeout(done, 5_000));
}
