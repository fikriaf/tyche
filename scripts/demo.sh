#!/bin/sh
# Starts everything on a local Stellar network and local copies of Base Sepolia and Ethereum Sepolia. Needs Docker, Node 24.7+, Rust and stellar-cli.
set -e
cd "$(dirname "$0")/.."

for tool in docker node cargo stellar; do
  command -v "$tool" >/dev/null || { echo "Missing: $tool. See 'What you need' in README.md."; exit 1; }
done

rpc() {
  curl -s -m 5 -X POST "http://localhost:$1" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\"}"
}

[ -d node_modules ] || npm ci --no-fund --no-audit
(cd smart-contract && rustup target add wasm32v1-none >/dev/null 2>&1 || true; stellar contract build)
npm run build -w frontend

if ! rpc 8000/rpc getHealth | grep -q '"healthy"'; then
  echo "Starting a local Stellar network. The first run downloads a large image."
  # A new network is empty, so forget the treasury from the last one.
  rm -f .local/local.json
  stellar container start local
  tries=0
  until rpc 8000/rpc getHealth | grep -q '"healthy"' && curl -s -o /dev/null -w '%{http_code}' http://localhost:8000/friendbot | grep -q 400; do
    tries=$((tries + 1))
    [ $tries -gt 100 ] && { echo "The local network did not start. Try: stellar container logs local"; exit 1; }
    sleep 3
  done
fi

# fork <port> <name> <RPC that keeps old blocks>
fork() {
  rpc "$1" anvil_nodeInfo | grep -q forkUrl && return
  echo "Starting a local copy of $2 Sepolia."
  docker run -d --rm --name "$2-local" -p "127.0.0.1:$1:8545" --entrypoint anvil \
    ghcr.io/foundry-rs/foundry:v1.11.0@sha256:73cea6c040a2389ba81024b192450226be495638e390d3aa1a943c69b4d94610 --host 0.0.0.0 --fork-url "$3" --auto-impersonate >/dev/null
  tries=0
  until rpc "$1" anvil_nodeInfo | grep -q forkUrl; do
    tries=$((tries + 1))
    [ $tries -gt 60 ] && { echo "The copy of $2 did not start. Try: docker logs $2-local"; exit 1; }
    sleep 1
  done
}
fork 8545 base https://sepolia.base.org
fork 8546 ethereum https://sepolia.drpc.org

export STELLAR_NETWORK=local
exec node --env-file-if-exists=.env.local backend/src/server.ts
