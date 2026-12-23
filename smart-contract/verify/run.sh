#!/bin/sh
# Repeats every proof and check. See README.md for the tools it needs.
# `run.sh breaks` instead checks that the proofs notice deliberate mistakes.
set -e
cd "$(dirname "$0")"

if [ "$1" = breaks ]; then
  for kind in lean model source; do echo "== $kind"; python3 mutants.py $kind; done
  exit
fi

echo "== The wasm and the Rust model agree"
(cd .. && stellar contract build --package treasury >/dev/null)
export TREASURY_WASM="$PWD/../target/wasm32v1-none/release/treasury.wasm"
shasum -a 256 <"$TREASURY_WASM"
mkdir -p target
(cd .. && CARGO_PROFILE_DEV_OPT_LEVEL=2 SEEDS="${SEEDS:-60}" TRACE="$PWD/verify/target/trace.txt" \
  cargo test --package treasury conformance -- --nocapture) >target/conformance.log 2>&1 ||
  { tail -40 target/conformance.log; exit 1; }
grep -E 'agree on|calls agree|test result' target/conformance.log

echo "== Lean: any sequence of calls"
(cd lean && lake build && lake env lean Axioms.lean >../target/axioms.log && cat ../target/axioms.log &&
  .lake/build/bin/replay ../target/trace.txt)
# Lean only warns about a proof that was left open.
if grep sorryAx target/axioms.log; then exit 1; fi

echo "== Kani: every input, on the contract's own source"
# Another version fails every proof within seconds, which looks like a broken contract.
cargo kani --version | grep -F 0.69.0 || { echo "This needs Kani 0.69.0. See README.md"; exit 1; }
cargo kani -p model -p source -j "${JOBS:-3}" --output-format terse >target/kani.log 2>&1 ||
  { cat target/kani.log; exit 1; }
cat target/kani.log
# A proof about cases that can't happen says nothing, and Kani lets it pass.
awk '/cover properties satisfied/ && ++all { sub(/.*\*\* /, ""); if ($1 != $3) { print "not reached: " $0; bad = 1 } } END { exit bad || !all }' target/kani.log
