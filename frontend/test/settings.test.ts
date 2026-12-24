import assert from "node:assert/strict";
import { test } from "node:test";

const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } });
const { change, current, showProfileOf } = await import("../src/settings.ts");

test("people who share a browser don't see each other's profile", () => {
  change({ name: "Owner", photo: "data:o", currency: "EUR" }); // one account, as before
  showProfileOf("ada@example.com");
  assert.deepEqual([current().name, current().photo, current().currency], ["", "", "EUR"]);
  change({ name: "Ada", bio: "Keeps the books" });
  showProfileOf("bob@example.com");
  assert.deepEqual([current().name, current().bio], ["", ""]);
  change({ name: "Bob", currency: "IDR" });
  showProfileOf("ada@example.com");
  assert.deepEqual([current().name, current().bio, current().currency], ["Ada", "Keeps the books", "IDR"]);
  showProfileOf(undefined);
  assert.deepEqual([current().name, current().photo], ["Owner", "data:o"]);
});
