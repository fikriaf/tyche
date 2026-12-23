//! Kani: every input, and every state that satisfies `inv`. `inv` holds after
//! `init` and is kept by every step, so each result holds after any number of steps.
use super::*;

fn any_policy() -> Policy {
    Policy {
        per_transfer: kani::any(),
        per_day: kani::any(),
        max_exposure: kani::any(),
        max_fee: kani::any(),
    }
}

fn any_state() -> State {
    State {
        owner: kani::any(),
        agent: kani::any(),
        policy: any_policy(),
        usage: Usage {
            day: kani::any(),
            sent_today: kani::any(),
            exposure: kani::any(),
            returned: kani::any(),
            transfers: kani::any(),
        },
        frozen: kani::any(),
    }
}

fn any_ledger() -> Ledger {
    Ledger { timestamp: kani::any(), sequence: kani::any() }
}

fn any_transfer() -> Transfer {
    Transfer {
        amount: kani::any(),
        max_fee: kani::any(),
        sequence: kani::any(),
        valid_until: kani::any(),
    }
}

fn any_op() -> Op {
    match kani::any::<u8>() {
        0 => Op::Bridge {
            key: kani::any(),
            signed: kani::any(),
            transfer: any_transfer(),
            approved: kani::any(),
            in_use: kani::any(),
            external_ok: kani::any(),
        },
        1 => Op::RecordReturn { auth: kani::any(), total: kani::any() },
        2 => Op::SetPolicy { auth: kani::any(), policy: any_policy() },
        3 => Op::SetFrozen { auth: kani::any(), frozen: kani::any() },
        4 => Op::SetAgent { auth: kani::any(), agent: kani::any() },
        5 => Op::Freeze { key: kani::any(), signed: kani::any(), valid_until: kani::any() },
        6 => Op::WithdrawAll { auth: kani::any(), balance: kani::any(), external_ok: kani::any() },
        _ => Op::SetOwner { auth: kani::any(), owner: kani::any(), proof_ok: kani::any() },
    }
}

fn valid(p: &Policy) -> bool {
    p.per_transfer >= 0 && p.per_day >= 0 && p.max_exposure >= 0 && p.max_fee >= 0
}

fn inv(s: &State) -> bool {
    let u = &s.usage;
    u.sent_today >= 0
        && u.exposure >= 0
        && u.returned >= 0
        && valid(&s.policy)
        && s.owner != s.agent
}

/// Both parts are in 0..2^127, so the sum is exact in u128.
fn burned(s: &State) -> u128 {
    s.usage.exposure as u128 + s.usage.returned as u128
}

/// 1, 6: the invariant starts true with nothing burned.
#[kani::proof]
#[kani::solver(z3)]
fn init_establishes_the_invariant() {
    let (owner, agent, policy) = (kani::any(), kani::any(), any_policy());
    if refuse_init(owner, agent, &policy).is_none() {
        let s = new_state(owner, agent, policy, any_ledger());
        kani::cover!(true, "a constructor call succeeds");
        assert!(inv(&s) && burned(&s) == 0 && s.usage.transfers == 0 && !s.frozen);
    }
}

/// 1, 3, 5, 6 for one arbitrary step of any kind.
#[kani::proof]
#[kani::solver(z3)]
fn every_step_keeps_the_books() {
    let before = any_state();
    kani::assume(inv(&before));
    let (now, op) = (any_ledger(), any_op());
    let mut s = before;
    let out = step(&mut s, now, op);
    kani::cover!(out == Ok, "a step succeeds");
    kani::cover!(out == Overflow, "overflow is reachable, and aborts");

    assert!(inv(&s));
    assert!(s.usage.returned >= before.usage.returned);
    if out != Ok {
        assert!(s == before);
    }
    match op {
        Op::Bridge { transfer: t, .. } if out == Ok => {
            assert!(burned(&s) == burned(&before) + t.amount as u128);
            assert!(t.sequence == before.usage.transfers);
            assert!(s.usage.transfers as u128 == before.usage.transfers as u128 + 1);
            assert!(s.usage.returned == before.usage.returned);
        }
        _ => {
            assert!(burned(&s) == burned(&before));
            assert!(s.usage.transfers == before.usage.transfers);
        }
    }
    // Only an accepted bridge can overflow, never an owner call.
    if out == Overflow {
        assert!(matches!(op, Op::Bridge { .. }));
    }
}

/// 2: everything that is true of an accepted bridge.
#[kani::proof]
#[kani::solver(z3)]
fn an_accepted_bridge_is_within_every_limit() {
    let before = any_state();
    kani::assume(inv(&before));
    let now = any_ledger();
    let t = any_transfer();
    let (key, signed, approved) = (kani::any(), kani::any(), kani::any());
    let (in_use, external_ok) = (kani::any(), kani::any());
    let mut s = before;
    let op = Op::Bridge { key, signed, transfer: t, approved, in_use, external_ok };
    if step(&mut s, now, op) == Ok {
        let p = before.policy;
        kani::cover!(t.amount == p.per_transfer, "the transfer limit is reachable");
        kani::cover!(s.usage.sent_today == p.per_day, "the daily limit is reachable");
        kani::cover!(s.usage.exposure == p.max_exposure, "the exposure limit is reachable");
        assert!(0 < t.amount && t.amount <= p.per_transfer && t.amount % 10 == 0);
        assert!(0 <= t.max_fee && t.max_fee <= p.max_fee && t.max_fee <= t.amount / 10);
        assert!(t.max_fee % 10 == 0);
        assert!(s.usage.sent_today <= p.per_day && s.usage.sent_today >= t.amount);
        assert!(s.usage.exposure <= p.max_exposure && s.usage.exposure >= t.amount);
        assert!(!before.frozen && approved && !in_use && signed && key == before.agent);
        kani::cover!(t.valid_until as u64 == now.sequence as u64 + 720, "a full hour is allowed");
        // In u64, so the bound itself cannot wrap.
        assert!(now.sequence <= t.valid_until);
        assert!(t.valid_until as u64 <= now.sequence as u64 + 720);
        assert!(s.usage.day == now.timestamp / 86_400);
    }
}

/// 4: `total` and `peak` are what an outside observer adds up for the ledger's
/// day: accepted money, and the largest `per_day` in force so far.
#[kani::proof]
#[kani::solver(z3)]
fn a_day_never_exceeds_its_largest_daily_limit() {
    let before = any_state();
    kani::assume(inv(&before));
    let now = any_ledger();
    let today = now.timestamp / 86_400;
    // Ledger time never goes back.
    kani::assume(today >= before.usage.day);
    let (total, peak): (i128, i128) = (kani::any(), kani::any());
    if today == before.usage.day {
        kani::assume(total == before.usage.sent_today);
    } else {
        // An accepted bridge today would have stored today's date.
        kani::assume(total == 0);
    }
    kani::assume(0 <= total && total <= peak);

    let op = any_op();
    let mut s = before;
    let out = step(&mut s, now, op);
    let peak = peak.max(before.policy.per_day);
    let total = match op {
        Op::Bridge { transfer, .. } if out == Ok => {
            assert!(total <= i128::MAX - transfer.amount);
            total + transfer.amount
        }
        _ => total,
    };
    assert!(total <= peak);
    // The same relation holds for the next step.
    assert!(s.usage.day <= today);
    if s.usage.day == today {
        assert!(s.usage.sent_today == total);
    } else {
        assert!(total == 0);
    }
}

/// 5: the same lifetime total counts once, even with any step in between.
#[kani::proof]
#[kani::solver(z3)]
fn a_return_recorded_twice_counts_once() {
    let mut s = any_state();
    kani::assume(inv(&s));
    let again = Op::RecordReturn { auth: true, total: kani::any() };
    kani::assume(step(&mut s, any_ledger(), again) == Ok);
    let _ = step(&mut s, any_ledger(), any_op());
    let before = s;
    assert!(step(&mut s, any_ledger(), again) == Err(Error::InvalidAmount));
    assert!(s == before);
}

/// `freeze` succeeds exactly when it should, and then changes only `frozen`.
#[kani::proof]
#[kani::solver(z3)]
fn freeze_only_freezes() {
    let before = any_state();
    let now = any_ledger();
    let (key, signed, valid_until): (Key, bool, u32) = (kani::any(), kani::any(), kani::any());
    let mut s = before;
    let out = step(&mut s, now, Op::Freeze { key, signed, valid_until });
    kani::cover!(out == Ok, "a freeze succeeds");
    // In u64, so the bound itself cannot wrap.
    let in_time = now.sequence <= valid_until && valid_until as u64 <= now.sequence as u64 + 720;
    assert!((out == Ok) == (!before.frozen && in_time && signed && key == before.agent));
    assert!(s == State { frozen: before.frozen || out == Ok, ..before });
}

/// While frozen, no bridge succeeds, and only the owner's `set_frozen(false)` ends it.
#[kani::proof]
#[kani::solver(z3)]
fn only_the_owner_unfreezes() {
    let before = any_state();
    kani::assume(inv(&before) && before.frozen);
    let op = any_op();
    let mut s = before;
    let out = step(&mut s, any_ledger(), op);
    kani::cover!(!s.frozen, "the owner can unfreeze");
    if !s.frozen {
        assert!(op == Op::SetFrozen { auth: true, frozen: false });
    }
    if let Op::Bridge { .. } = op {
        assert!(out != Ok && s == before);
    }
}
