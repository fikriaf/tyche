// The accountant's figures have to add up, and its words may not bring a number of their own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { books, explain, facts, plainly, report, usesOnly, type Records } from "../src/accountant.ts";
import type { Ai } from "../src/agent.ts";
import { config } from "../src/config.ts";
import { USDC } from "../src/treasury.ts";

const DAY = 86_400_000, NOW = 100 * DAY;
let id = 0;
const move = (day: number, amount: number, out: boolean, other: string | null, hash = `h${id++}`) =>
  ({ id: `e${id}`, hash, at: day * DAY, amount: String(BigInt(amount) * USDC), out, other });
/** 1,000 in, two refills of 100, 20 to the purse of which 5 came back, 50 withdrawn: 735 left. */
const records: Records = {
  since: 80 * DAY,
  balance: 735n * USDC,
  list: [
    move(80, 1_000, false, "GDEPOSIT"), move(91, 100, true, "CIRCLE", "r1"), move(92, 20, true, "PURSE"), move(93, 50, true, "GOUT"),
    move(94, 5, false, "PURSE"), move(95, 100, true, "CIRCLE", "r2"),
  ],
  refills: new Map([["r1", USDC / 2n], ["r2", USDC / 2n]]),
  purse: "PURSE",
  bought: [{ at: 96 * DAY, amount: String(USDC / 10n) }, { at: 70 * DAY, amount: String(USDC) }],
};
const usdc = (x: number) => BigInt(x * 100) * (USDC / 100n);

test("every period adds up", () => {
  const month = books(records, 90 * DAY, NOW)!;
  assert.deepEqual(month, {
    from: 90 * DAY, to: NOW, opening: usdc(1_000), cameIn: 0n, refills: usdc(200), toPurse: usdc(15), withdrawn: usdc(50), closing: usdc(735),
    fees: usdc(1), bought: usdc(0.1), result: -usdc(51.1), daysLeft: 34,
  });
  for (let from = 60; from < 100; from++) for (let to = from + 1; to <= 100; to++) {
    const b = books(records, from * DAY, to * DAY);
    if (to <= 80) assert.equal(b, undefined, "nothing is known about this time");
    else assert.equal(b!.opening + b!.cameIn - b!.refills - b!.toPurse - b!.withdrawn, b!.closing, `${from} to ${to}`);
  }
});

test("books start where the history does, and say no pace that they can't know", () => {
  const all = books(records, 0, NOW)!;
  assert.equal(all.from, 80 * DAY);
  assert.equal(all.opening, 0n);
  assert.equal(all.result, usdc(1_000 - 51.1));
  assert.equal(books(records, 94 * DAY + 1, 96 * DAY)!.daysLeft, undefined, "an older period says nothing about today");
  assert.equal(books(records, 98 * DAY, NOW)!.daysLeft, undefined, "two days are no pace");
});

test("the fixed words say what happened, and only that", () => {
  const month = plainly(books(records, 90 * DAY, NOW)!, "month");
  for (const part of [/200\.00 USDC to your wallets/, /at most 1\.00 USDC/, /50\.00 USDC was withdrawn/, /51\.10 USDC/, /735\.00 USDC/, /about 34 days/])
    assert.match(month, part);
  assert.ok(usesOnly(month, facts(books(records, 90 * DAY, NOW)!, "month")));
  assert.match(plainly(books(records, 98 * DAY, NOW)!, "day"), /^Nothing moved in the last 24 hours\. The treasury holds 735\.00 USDC\.$/);
  assert.match(plainly(books(records, 80 * DAY, 81 * DAY)!, "last"), /profit only if/);
});

test("a number that is not in the books is noticed", () => {
  const known = "Came in: 1,000.00 USDC in the last 24 hours. Left: 0.50 USDC";
  for (const good of ["You got 1,000.00 USDC.", "You got 1000 USDC, and 0.5 is left.", "Nothing to say."]) assert.ok(usesOnly(good, known), good);
  for (const bad of ["You got 1,000.01 USDC.", "That is 50% more.", "Left: 05 or 10,00"]) assert.ok(!usesOnly(bad, known), bad);
});

/** A model that says what it is told to say. */
async function model(says: string, work: (ai: Ai, asked: string[]) => Promise<void>) {
  const { createServer } = await import("node:http");
  const asked: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    asked.push(body);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: "1", object: "chat.completion", created: 1, model: "m", system_fingerprint: null,
      choices: [{ index: 0, finish_reason: "stop", logprobs: null, message: { role: "assistant", content: says } }],
    }));
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    await work({ ...config.ai, key: "test", model: "m", url: `http://127.0.0.1:${(server.address() as any).port}` }, asked);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

test("the model's words are shown when they are true to the books, without its decoration", () =>
  model("**Good news.** You have 735.00 USDC\nleft.", async (ai, asked) => {
    const known = facts(books(records, 90 * DAY, NOW)!, "month");
    assert.equal(await explain(known, ai), "Good news. You have 735.00 USDC left.");
    // It learns amounts, and no address or web address.
    assert.doesNotMatch(asked[0], /GDEPOSIT|GOUT|CIRCLE|PURSE/);
  }));

test("a text with a made-up number, or an endless one, is not shown", async () => {
  const known = facts(books(records, 90 * DAY, NOW)!, "month");
  for (const says of ["You made a profit of 900.00 USDC!", "", "word ".repeat(400), "You have 735.00 USDC left. Keep it safe at evil.example"])
    await model(says, async (ai) => assert.equal(await explain(known, ai), undefined, says.slice(0, 40)));
});

test("the model is asked once for the same books", () =>
  model("You have 735.00 USDC left.", async (ai, asked) => {
    const known = facts(books(records, 90 * DAY, NOW)!, "month");
    assert.deepEqual(report(known, ai), { isWriting: true });
    assert.deepEqual(report(known, ai), { isWriting: true });
    while (report(known, ai).isWriting) await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual(report(known, ai), { isWriting: false, text: "You have 735.00 USDC left." });
    assert.deepEqual(report("other books", { ...ai, key: undefined }), { isWriting: false });
    assert.equal(asked.length, 1);
  }));
