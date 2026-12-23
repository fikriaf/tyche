import assert from "node:assert/strict";
import { test } from "node:test";

// These files look into the browser's storage as they load.
const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  },
});
const { balanceOverTime, currencyAt, from, perAddress, number, trace } = await import("../src/money.ts");
const { username, website } = await import("../src/settings.ts");
const { agentNews, answer, LOST, TOPICS } = await import("../src/news.ts");

const USDC = 10_000_000n;
const move = (at: number, whole: number, out = false, other = "GA") =>
  ({ id: String(at), hash: "", at, amount: String(BigInt(whole) * USDC), out, other });

test("the balance line is counted back from what the treasury holds now", () => {
  const points = balanceOverTime({ since: 0, balance: String(250n * USDC), list: [move(10, 300), move(20, 50, true)] }, 30);
  assert.deepEqual(points.map((p) => [p.at, p.balance / USDC]), [[10, 0n], [10, 300n], [20, 250n], [30, 250n]]);
});
test("money from before the history starts is in the first point", () => {
  const points = balanceOverTime({ since: 5, balance: String(500n * USDC), list: [move(10, 100)] }, 30);
  assert.deepEqual([points[0].at, points[0].balance / USDC], [5, 400n]);
});
test("a later start keeps the balance of that moment", () => {
  const points = from(balanceOverTime({ since: 0, balance: String(250n * USDC), list: [move(10, 300), move(20, 50, true)] }, 30), 15);
  assert.deepEqual(points.map((p) => [p.at, p.balance / USDC]), [[15, 300n], [20, 250n], [30, 250n]]);
});
test("addresses beyond the largest ones become one group and no money is lost", () => {
  const { top, rest } = perAddress([move(1, 5, false, "A"), move(2, 9, false, "B"), move(3, 1, false, "C"), move(4, 2, false, "D"), move(5, 6, false, "A")], 3);
  assert.deepEqual(top.map((side) => [side.other, side.sum / USDC, side.count]), [["A", 11n, 2], ["B", 9n, 1]]);
  assert.deepEqual([rest!.sum / USDC, rest!.addresses], [3n, 2]);
});

test("tracing a place finds where its money came from and went, and nothing beside that", () => {
  const steps = [["deposit", "treasury"], ["treasury", "base"], ["treasury", "purse"], ["purse", "shop"], ["base", "spent"]]
    .map(([source, target]) => ({ source, target }));
  assert.deepEqual([...trace(steps, "purse")].sort(), ["deposit", "purse", "shop", "treasury"]);
  assert.deepEqual([...trace(steps, "deposit")].length, 6);
});

test("the region decides the currency, and a dollar region needs none", () => {
  assert.equal(currencyAt("id-ID", "Asia/Jakarta"), "IDR");
  assert.equal(currencyAt("en-US", "America/New_York"), "");
});

test("a website becomes a link to the web, and nothing else does", () => {
  assert.equal(website(" example.com/me "), "https://example.com/me");
  assert.equal(website("http://example.com"), "http://example.com/");
  assert.equal(website(""), "");
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "localhost", "two words", "https://a@example.com", "example.com:80:80"])
    assert.throws(() => website(bad), /Enter an address/, bad);
});
test("a username can be typed or pasted, but never a different link", () => {
  assert.equal(username("github", " https://github.com/octocat/ "), "octocat");
  assert.equal(username("x", "@stellarorg"), "stellarorg");
  assert.equal(username("x", ""), "");
  for (const bad of ["javascript:alert(1)", "https://evil.example/octocat", "octo cat", "a/b", "../x"])
    assert.throws(() => username("github", bad), bad);
});

const thought = "Base has 60.00 USDC, above the 50.00 USDC floor";
const base = {
  domain: 6, name: "Base", floor: String(50n * USDC), target: String(100n * USDC), balance: String(60n * USDC), onTheWay: "0", approved: true, thought,
};
const state = {
  balance: String(400n * USDC), wallets: [base], thought, transfers: [],
  status: {
    frozen: false,
    policy: { per_transfer: String(100n * USDC), per_day: String(250n * USDC), max_exposure: String(400n * USDC), max_fee: "0" },
    usage: { sent_today: String(100n * USDC), exposure: String(100n * USDC), returned: "0" },
  },
} as unknown as Parameters<typeof answer>[1];
test("the chat answers from the state, in English and Indonesian", () => {
  assert.match(answer("How much can you still send today?", state, 0n)!, /^Up to 150\.00 USDC more today/);
  assert.match(answer("berapa saldo saya", state, 0n)!, /^400\.00 USDC in your treasury and 60\.00 USDC/);
  assert.match(answer("is it hacked? stop!", state, 0n)!, /Freeze transfers/);
  assert.equal(answer("what is the meaning of life", state, 0n), undefined);
  for (const { ask } of TOPICS) assert.notEqual(answer(ask, state, 0n) ?? LOST, LOST);
});

test("with several wallets, the news is about the one that matters", () => {
  const about = (over: object, ...transfers: object[]) => {
    const { says, next } = agentNews({ ...state, transfers, wallets: [base, { ...base, domain: 0, name: "Ethereum", ...over }] } as typeof state);
    return [says, next];
  };
  assert.deepEqual(about({ balance: String(55n * USDC) }), ["Your wallets have enough for now.", "After another 5.00 USDC is spent on Ethereum"]);
  assert.deepEqual(about({ approved: false, balance: "0" }), ["Your Base wallet has enough for now.", "After another 10.00 USDC is spent"]);
  assert.equal(about({ balance: null, thought: "Can't check Ethereum: it did not answer" })[0], "Can't check Ethereum right now. Trying again.");
  const refill = { domain: 0, status: "burned", amount: String(100n * USDC) };
  assert.equal(about({ onTheWay: refill.amount }, refill)[0], "Sending 100.00 USDC to Ethereum.");
  assert.match(about({ trouble: "No token account" })[0], /^No token account/);
});

test("a decimal comma is never read as thousands", () => {
  assert.equal(number("25,50"), null);
  assert.equal(number("1,5"), null);
  assert.equal(number("16,250,000.5"), 16_250_000.5);
  assert.equal(number("1000"), 1000);
});

test("an odd browser language does not break the page", () => {
  assert.equal(currencyAt("en-US@posix", "UTC"), "");
  assert.equal(currencyAt("", "UTC"), "");
  assert.equal(currencyAt("zh-Hans-CN", "UTC"), "CNY");
});
