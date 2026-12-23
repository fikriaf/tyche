import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("the OpenAPI file lists exactly the routes that the server has", () => {
  const served = [...(read("backend/src/server.ts") + read("backend/src/account.ts")).matchAll(/^ {2}(?:async )?"(GET|POST) (\/api\/[^"]+)"[(:]/gm)].map(([, method, path]) => `${method} ${path}`);
  const listed = [...read("document/openapi.yaml").matchAll(/^ {2}(\/api\/\S+):\n {4}(get|post):/gm)].map(([, path, method]) => `${method.toUpperCase()} ${path}`);
  assert.ok(served.length);
  assert.deepEqual(listed.sort(), served.sort());
});
