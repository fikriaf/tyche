#!/bin/sh
# Starts everything on a local Stellar network. Needs Docker, Node 24.7+, Rust and stellar-cli.
set -e
cd "$(dirname "$0")/.."

for tool in docker node cargo stellar; do
  command -v "$tool" >/dev/null || { echo "Missing: $tool. See 'What you need' in README.md."; exit 1; }
done

rpc() {
  curl -s -m 5 -X POST http://localhost:8000/rpc -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\"}"
}

[ -d node_modules ] || npm install --no-fund --no-audit
(cd smart-contract && rustup target add wasm32v1-none >/dev/null 2>&1 || true; stellar contract build)
npm run build -w frontend

if ! rpc getHealth | grep -q '"healthy"'; then
  echo "Starting a local Stellar network. The first run downloads a large image."
  # A new network is empty, so forget the treasury from the last one.
  rm -f .local/local.json
  stellar container start local
  tries=0
  until rpc getHealth | grep -q '"healthy"' && curl -s -o /dev/null -w '%{http_code}' http://localhost:8000/friendbot | grep -q 400; do
    tries=$((tries + 1))
    [ $tries -gt 100 ] && { echo "The local network did not start. Try: stellar container logs local"; exit 1; }
    sleep 3
  done
fi

export STELLAR_NETWORK=local
exec node --env-file-if-exists=.env.local backend/src/server.ts
