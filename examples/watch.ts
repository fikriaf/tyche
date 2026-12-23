// Prints each refill as it moves, and why the agent acts or waits. Needs no key.
//   node examples/watch.ts
const url = process.env.TYCHE_URL ?? "http://127.0.0.1:4000";
const seen = new Map<string, string>();
let last = "";

const say = (...words: string[]) => console.log(new Date().toLocaleTimeString(), ...words);

while (true) {
  try {
    const answer = await fetch(`${url}/api/state`);
    const state = await answer.json();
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
