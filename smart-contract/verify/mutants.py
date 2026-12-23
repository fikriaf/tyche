#!/usr/bin/env python3
"""Breaks the models and the contract on purpose; every proof run must then fail.
Works on copies in a temporary folder.
Usage: mutants.py lean|model|source [name ...]   (needs lake / cargo kani on PATH)"""
import pathlib, re, shutil, subprocess, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
kind = sys.argv[1]
only = sys.argv[2:]  # names, to run a few

# name: {kind: (old, new)}
M = {
    "baseline": {k: ("", "") for k in ("lean", "model", "source")},
    "daily limit dropped": {
        "lean": ("if sent > s.policy.perDay then", "if False then"),
        "model": ("if usage.sent_today > policy.per_day {", "if false {"),
        "source": ("if usage.sent_today > policy.per_day {", "if false {"),
    },
    "exposure limit off by one unit": {
        "lean": ("else if exposure > s.policy.maxExposure then", "else if exposure > s.policy.maxExposure + 10 then"),
        "model": ("if usage.exposure > policy.max_exposure {", "if usage.exposure - 10 > policy.max_exposure {"),
        "source": ("if usage.exposure > policy.max_exposure {", "if usage.exposure - 10 > policy.max_exposure {"),
    },
    "zero amount accepted (< instead of <=)": {
        "lean": ("if t.amount ≤ 0 ∨", "if t.amount < 0 ∨"),
        "model": ("if amount <= 0 ||", "if amount < 0 ||"),
        "source": ("if amount <= 0 ||", "if amount < 0 ||"),
    },
    "fee may have a decimal that Circle drops": {
        "lean": (" ∨ t.maxFee % 10 ≠ 0 then", " then"),
        "model": (" || max_fee % CCTP_UNIT != 0 {", " {"),
        "source": (" || max_fee % CCTP_UNIT != 0 {", " {"),
    },
    "sequence number not increased": {
        "lean": ("{ u with sentToday := sent, exposure, transfers }", "{ u with sentToday := sent, exposure }"),
        "model": ("usage.transfers.checked_add(1)", "usage.transfers.checked_add(0)"),
        "source": ("usage.transfers += 1;", "usage.transfers += 0;"),
    },
    "day counter reset by every call": {
        "lean": ("if s.usage.day ≠ dayOf l then", "if True then"),
        "model": ("if usage.day != day {", "if true {"),
        "source": ("if usage.day != day {", "if true {"),
    },
    "return is relative, not a lifetime total": {
        "lean": ("returned := total } }, .ok)", "returned := u.returned + amount + amount } }, .ok)"),
        "model": ("usage.returned = total;", "usage.returned += total;"),
        "source": ("usage.returned = total;", "usage.returned += total;"),
    },
    "old fee rule (fee below amount)": {
        "lean": ("t.maxFee > t.amount / 10 then", "t.maxFee ≥ t.amount then"),
        "model": ("max_fee > amount / 10", "max_fee >= amount"),
        "source": ("max_fee > amount / 10", "max_fee >= amount"),
    },
    "no upper bound on valid_until": {
        "lean": (" ∨ t.validUntil - l.sequence > 720 then", " then"),
        "model": ("sequence != usage.transfers || now > valid_until || valid_until - now > MAX_VALID_LEDGERS {", "sequence != usage.transfers || now > valid_until {"),
        "source": (" || valid_until - now > MAX_VALID_LEDGERS\n", "\n"),
    },
    "expiry checked after the subtraction": {
        "model": ("transfers || now > valid_until || valid_until", "transfers || valid_until"),
        "source": ("transfers || now > valid_until || valid_until", "transfers || valid_until"),
    },
    "bridge ignores the freeze": {
        "lean": ("else if s.frozen then (s, .err .frozen)\n  else if t.amount", "else if False then (s, .err .frozen)\n  else if t.amount"),
        "model": ("""    if s.frozen {
        return Err(Error::Frozen);
    }
    if amount""", """    if false {
        return Err(Error::Frozen);
    }
    if amount"""),
        "source": ("""if get::<bool>(&env, &DataKey::Frozen) {
            return Err(Error::Frozen);
        }
        if amount""", """if false {
            return Err(Error::Frozen);
        }
        if amount"""),
    },
    "freeze unfreezes": {
        "lean": ("({ s with frozen := true }, .ok)", "({ s with frozen := false }, .ok)"),
        "model": ("s.frozen = true;", "s.frozen = false;"),
        "source": ("set(&DataKey::Frozen, &true);", "set(&DataKey::Frozen, &false);"),
    },
    "freeze signature never expires": {
        "lean": ("else if l.sequence > validUntil ∨ validUntil - l.sequence > 720 then", "else if False then"),
        "model": ("if now > valid_until || valid_until - now > MAX_VALID_LEDGERS {\n        return Err(Error::StaleTransfer);\n    }\n    if s.frozen {\n        return Err(Error::Frozen);\n    }\n    s.frozen",
                  "if s.frozen {\n        return Err(Error::Frozen);\n    }\n    s.frozen"),
        "source": ("if now > valid_until || valid_until - now > MAX_VALID_LEDGERS {", "if false {"),
    },
    "anyone can unfreeze": {
        "lean": ("| .setFrozen auth frozen => if ¬ auth then (s, .trap)", "| .setFrozen auth frozen => if ¬ auth ∧ frozen then (s, .trap)"),
        "model": ("Op::SetFrozen { auth, frozen } => {\n            if !auth {", "Op::SetFrozen { auth, frozen } => {\n            if !auth && frozen {"),
        "source": ("pub fn set_frozen(env: Env, frozen: bool) {\n        authorize(&env);", "pub fn set_frozen(env: Env, frozen: bool) {\n        if frozen { authorize(&env); }"),
    },
    "the owner's allowance is replaced": {
        "lean": ("else if inUse then", "else if False then"),
        "model": ("if in_use {", "if false {"),
        "source": ("if token.allowance(&me, &messenger) != 0 {", "if false {"),
    },
    "the wrong allowance is looked at": {
        "source": ("token.allowance(&me, &messenger)", "token.allowance(&me, &usdc)"),
    },
    "anyone can withdraw everything": {
        "source": ("to: Address) -> Result<(), Error> {\n        authorize(&env);", "to: Address) -> Result<(), Error> {"),
    },
    "withdraw_all leaves something behind": {
        "source": ("usdc.transfer(&me, &to, &all);", "usdc.transfer(&me, &to, &(all - 1));"),
    },
    "sum wraps instead of aborting": {
        "lean": ("then some (a + b) else none\n\ndef add64", "then some (a + b) else some (a + b - 340282366920938463463374607431768211456)\n\ndef add64"),
        "model": ("usage.exposure.checked_add(amount)", "Some(usage.exposure.wrapping_add(amount))"),
        "source": ("usage.exposure += amount;", "usage.exposure = usage.exposure.wrapping_add(amount);"),
    },
}

def rejections(out):
    """Failed checks of the harnesses whose own verdict is FAILED, without timeouts.
    An overflow proof that succeeds also lists the panics it expects."""
    checks, why = {}, set()
    for thread, line in re.findall(r"^(Thread \d+): (.*)$", out, re.M):
        if "Checking harness" in line:
            checks[thread] = set()
        elif "Failed Checks: " in line:
            checks[thread].add(line.split("Failed Checks: ")[1].strip()[:110])
        elif "VERIFICATION:- FAILED" in line:
            why |= checks[thread]
    return why


temporary = tempfile.TemporaryDirectory()
tree = pathlib.Path(temporary.name)
shutil.copytree(HERE, tree / "verify", ignore=shutil.ignore_patterns("target", ".lake"))
shutil.copytree(HERE / "../treasury/src", tree / "treasury/src")
path = tree / {"lean": "verify/lean/Treasury/Model.lean", "model": "verify/model/src/lib.rs",
               "source": "treasury/src/lib.rs"}[kind]
clean = path.read_text()
if kind != "lean":
    # Finding a counterexample needs no huge dates or amounts, and SAT is slow at
    # dividing them. The proofs of the real code keep the full ranges.
    p = tree / {"model": "verify/model/src/proofs.rs", "source": "verify/source/src/lib.rs"}[kind]
    small = p.read_text()
    for old, new in (("timestamp: kani::any()", "timestamp: kani::any::<u32>() as u64"),
                     ("amount: kani::any()", "amount: kani::any::<i16>() as i128")):
        assert small.count(old) == 1, old
        small = small.replace(old, new)
    p.write_text(small)
missed = 0
for name, by in M.items():
    if kind not in by or only and name not in only:
        continue
    old, new = by[kind]
    if old:
        assert clean.count(old) == 1, (name, clean.count(old))
    path.write_text(clean.replace(old, new) if old else clean)
    if kind == "lean":
        r = subprocess.run(["lake", "build", "Treasury"], cwd=tree / "verify/lean", capture_output=True, text=True)
        lines = re.findall(r"error: Treasury/Proofs.lean:(\d+)", r.stdout + r.stderr)
        src = (tree / "verify/lean/Treasury/Proofs.lean").read_text().splitlines()
        why = {next(m[1] for m in (re.match(r"(?:theorem|example)\s*([\w.]*)", l) for l in reversed(src[:int(n)])) if m) for n in lines}
    else:
        harness = [] if kind == "model" else ["--harness", "bridge_is_the_model", "--harness", "record_return_is_the_model",
                                                "--harness", "bridge_never_returns_after_overflow",
                                                "--harness", "withdraw_all_is_the_model", "--harness", "freeze_is_the_model", "--harness", "set_frozen_is_the_model"]
        r = subprocess.run(["cargo", "kani", "-p", kind, "-j", "3", "--output-format", "terse", "--solver", "cadical",
                            "--harness-timeout", "5m", "-Z", "unstable-options", *harness],
                           cwd=tree / "verify", capture_output=True, text=True)
        out = r.stdout + r.stderr
        assert "Complete - " in out, out[-3000:]
        why = rejections(out)
        assert why or "VERIFICATION:- FAILED" not in out, "can't read this output: is this Kani 0.69?"
    # A timeout alone is not a rejection, and not a proof either.
    killed = bool(why)
    if not killed and r.returncode:
        print(f"BAD  {name}: no answer in time", flush=True)
        missed += 1
        continue
    ok = killed == (name != "baseline")
    missed += not ok
    print(f"{'ok  ' if ok else 'BAD '} {name}: {'REJECTED by ' + '; '.join(sorted(why)) if killed else 'proved'}", flush=True)
sys.exit(missed)
