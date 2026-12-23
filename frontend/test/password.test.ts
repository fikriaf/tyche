import assert from "node:assert/strict";
import { test } from "node:test";
import { keyFromSeed, keyHash, toHex } from "../../backend/src/treasury.ts";

// treasury.ts opens the key it finds in the browser's storage as it loads.
const seed = "5a".repeat(32);
const kept = new Map([["owner-seed", seed]]);
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  },
});
const { hasPassword, holdsKey, isLocked, lock, removePassword, setPassword, unlock } = await import("../src/treasury.ts");
const state = { status: { owner: toHex(keyHash(keyFromSeed(Buffer.from(seed, "hex")).publicKey)) } } as Parameters<typeof holdsKey>[0];

test("a password leaves only an encrypted key in the browser", async () => {
  assert.ok(holdsKey(state));
  await setPassword("correct horse 7");
  assert.ok(holdsKey(state) && hasPassword());
  assert.deepEqual([...kept.keys()], ["owner-locked"]);
  assert.ok(!kept.get("owner-locked")!.includes(seed));

  lock();
  assert.ok(!holdsKey(state) && isLocked(state));
  await assert.rejects(unlock("correct horse 8"), /not the password/);
  assert.ok(isLocked(state));
  await unlock("correct horse 7");
  assert.ok(holdsKey(state) && !isLocked(state));

  await assert.rejects(removePassword("nope"), /not the password/);
  assert.ok(hasPassword());
  await removePassword("correct horse 7");
  assert.deepEqual([...kept], [["owner-seed", seed]]);
});
