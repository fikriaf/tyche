# Proofs for the treasury contract

These checks cover the contract's own rules: its limits, its bookkeeping and its
freeze. They are mathematical proofs over a model, plus a long random test that
compares the model with the real wasm.

## What is proven

For every possible input and any sequence of calls:

1. `exposure + returned` is always the sum of all accepted transfers. `exposure`
   is never negative and `returned` never falls.
2. Every accepted transfer was within every limit at that moment: above zero, a
   multiple of 10, at most `per_transfer`, a fee that is a multiple of 10, of at
   most `max_fee` and a tenth of the amount, within `per_day` and `max_exposure`, to an approved
   address, with no allowance by the owner in the way, on a treasury that was not frozen, with
   `now <= valid_until <= now + 720`.
3. Sequence numbers are 0, 1, 2, … with no gap and no repeat, also across policy
   changes, freezes and new keys.
4. On one UTC day the accepted total never exceeds the largest `per_day` in force
   that day.
5. A refused call changes nothing. Recording the same return twice counts once.
6. Arithmetic never wraps around. An overflow aborts the call.
7. `freeze` succeeds only with the agent's signature, in time, on a treasury that
   is not frozen yet, and changes nothing but `frozen`. Only the owner's
   `set_frozen(false)` ends a freeze, and no transfer is accepted until then.
8. `withdraw_all` succeeds only with the owner's signature and money to send. It
   sends all of it and changes none of the contract's records.
9. No transfer changes an allowance that the owner gave Circle's contract.

## How

| Folder | What it does |
|---|---|
| `source/` | [Kani](https://github.com/model-checking/kani) proves that the functions in `../treasury/src/lib.rs`, unmodified, do exactly what the model in `model/` does |
| `model/` | The contract's rules in plain Rust. Kani proves the properties for one call from any state that can occur |
| `lean/` | The same rules in [Lean](https://lean-lang.org). It proves the properties for call sequences of any length |
| `conformance.rs` | Runs random calls, with real signatures and Circle's real contracts, against the built wasm and compares every answer with the model. Lean then replays the same calls |
| `mutants.py` | Puts mistakes into the models and the contract, one at a time. The proofs must fail for each |

`conformance.rs` is a module of `../treasury/src/test.rs`, so a plain `cargo test`
runs a short version of it.

## What is assumed

- **The host is modelled in `source/`.** Kani cannot run the real Soroban host, so
  `stub-sdk/` and `stub-macros/` stand in for it there, and only there.
- Signature checks are correct and cover the right message. `__check_auth` is not
  part of the proofs; the tests in `../treasury/src/test.rs` cover it.
- The three fixed values that `bridge` gives Circle (who may deliver, finality and
  the forwarding hook) are not compared in `source/`. The test
  `circle_is_told_exactly_what_to_pay_and_to_whom` checks them byte by byte.
- Storage returns what was written and does not expire. An aborted call undoes
  everything.
- USDC and Circle's contracts either do what they are asked or abort. They cannot
  call back into the treasury.
- Ledger time never goes back.
- The wasm does what the source says. This is tested with random calls, not proven.

## Run it

You need the tools for building the contract, `python3`, and:

- Kani 0.69: `cargo install --locked kani-verifier --version 0.69.0 && cargo kani setup`
- [Z3](https://github.com/Z3Prover/z3) 4.15, for Kani
- Lean 4.37.1, through [elan](https://github.com/leanprover/elan)
  (do not put Lean's own `bin` folder on your PATH: it has a `clang` that breaks Kani)

```sh
./run.sh         # everything
./run.sh breaks  # shows that the proofs notice mistakes
```

Each takes from several minutes to an hour. `SEEDS=200 ./run.sh` tries more random
calls. `JOBS=1 ./run.sh` uses less memory.

If you change a rule in the contract, change it in `model/src/lib.rs` and
`lean/Treasury/Model.lean` too. Until you do, the proofs fail.
