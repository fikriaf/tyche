#!/usr/bin/env bash
# Gives a treasury money, deletes its server with all its keys, and takes the money out with nothing but the owner key
# (examples/alone.ts). On a local network of its own, which it removes afterwards. Needs Docker and Node.js.
set -euo pipefail
cd "$(dirname "$0")/.."
export PORT="${PORT:-4402}"
dc() { docker compose -p tyche-lost "$@"; }
keep=$(mktemp -d)
trap 'dc down --volumes > /dev/null 2>&1; rm -rf "$keep"' EXIT

dc up --build --detach --wait
code=""
for _ in {1..30}; do
  code=$(dc logs app 2> /dev/null | sed -n 's/.*one-time code: //p' | tail -1)
  [ -n "$code" ] && break
  sleep 1
done
CODE="$code" KEEP="$keep" node --input-type=module -e '
  import { writeFileSync } from "node:fs";
  import { keyFromSeed, toHex } from "./backend/src/treasury.ts";
  let cookie = "";
  const api = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${process.env.PORT}/api/${path}`, body
      ? { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) } : { headers: { cookie } });
    const answer = await res.json();
    if (!res.ok) throw new Error(`${path}: ${answer.error}`);
    cookie = res.headers.getSetCookie()[0]?.split(";")[0] ?? cookie;
    return answer;
  };
  const seed = toHex(crypto.getRandomValues(new Uint8Array(32)));
  writeFileSync(`${process.env.KEEP}/key.txt`, seed, { mode: 0o600 });
  await api("account/sign-up", { name: "e2e", password: seed, code: process.env.CODE });
  await api("setup", { owner: toHex(keyFromSeed(Buffer.from(seed, "hex")).publicKey) });
  const { treasury, status } = await api("state");
  writeFileSync(`${process.env.KEEP}/names`, `${treasury} ${status.messenger}`);
'
read -r treasury to <<< "$(cat "$keep/names")" || true

dc rm --stop --force app
alone() { dc run --rm --no-deps -T --user "$(id -u)" -v "$keep/key.txt:/key.txt:ro" app node examples/alone.ts /key.txt "$treasury" "$@"; }
alone freeze
alone withdraw-all "$to" | tee "$keep/last"
grep -q "The treasury has 0.00 USDC now" "$keep/last"
echo "The money is out, and the server was gone."
