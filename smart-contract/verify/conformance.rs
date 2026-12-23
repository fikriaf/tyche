//! Drives the contract (the built wasm when `TREASURY_WASM` is set) and the pure
//! model in `model/` with the same random calls, and compares every result and the
//! whole state after each one. The bridge is Circle's real code. With `TRACE=<file>`
//! the calls and the contract's own answers are written out, so the Lean model can
//! be replayed against the contract as well.
//!
//! A module of `treasury/src/test.rs`, which has the setup and the signing.
use super::*;
#[allow(unexpected_cfgs)]
#[path = "model/src/lib.rs"]
mod model;
use model::{Ledger, Op, Outcome, State};
use soroban_sdk::InvokeError;
use std::{collections::BTreeMap, fmt::Write as _, format, println, string::String};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn pick<T: Copy>(&mut self, xs: &[T]) -> T {
        xs[self.below(xs.len() as u64) as usize]
    }
    fn one_in(&mut self, n: u64) -> bool {
        self.below(n) == 0
    }
}

const MAX: i128 = i128::MAX;
const MIN: i128 = i128::MIN;
/// The largest amount CCTP could carry: i128::MAX rounded down to ten.
const MAX10: i128 = MAX / 10 * 10;

fn words(b: &BytesN<32>) -> model::Key {
    let b = b.to_array();
    [
        u128::from_be_bytes(b[..16].try_into().unwrap()),
        u128::from_be_bytes(b[16..].try_into().unwrap()),
    ]
}

fn error(e: Error) -> Outcome {
    let same = match e {
        Error::UnknownSigner => model::Error::UnknownSigner,
        Error::StaleTransfer => model::Error::StaleTransfer,
        Error::Frozen => model::Error::Frozen,
        Error::InvalidAmount => model::Error::InvalidAmount,
        Error::DestinationNotApproved => model::Error::DestinationNotApproved,
        Error::FeeTooHigh => model::Error::FeeTooHigh,
        Error::OverTransferLimit => model::Error::OverTransferLimit,
        Error::OverDailyLimit => model::Error::OverDailyLimit,
        Error::OverExposureLimit => model::Error::OverExposureLimit,
        Error::InvalidPolicy => model::Error::InvalidPolicy,
        Error::KeysMustDiffer => model::Error::KeysMustDiffer,
        Error::AllowanceInUse => model::Error::AllowanceInUse,
    };
    assert_eq!(e as u32, same as u32);
    Outcome::Err(same)
}

/// The contract's answer. A host abort does not say why, so it is `Trap`.
fn answer<T, C>(r: Result<Result<T, C>, Result<Error, InvokeError>>) -> Outcome {
    match r {
        Ok(_) => Outcome::Ok,
        Err(Ok(e)) => error(e),
        Err(Err(_)) => Outcome::Trap,
    }
}

/// For the calls that have no contract error of their own.
fn done(ok: bool) -> Outcome {
    if ok {
        Outcome::Ok
    } else {
        Outcome::Trap
    }
}

/// What a caller of the contract can tell apart.
fn seen(o: Outcome) -> Outcome {
    if o == Outcome::Overflow {
        Outcome::Trap
    } else {
        o
    }
}

/// 0 = ok, 101..=112 = contract error, 99 = the host aborted.
fn code(o: Outcome) -> u32 {
    match seen(o) {
        Outcome::Ok => 0,
        Outcome::Err(e) => e as u32,
        _ => 99,
    }
}

fn state(s: &Status) -> State {
    let Policy { per_transfer, per_day, max_exposure, max_fee } = s.policy;
    let Usage { day, sent_today, exposure, returned, transfers } = s.usage;
    State {
        owner: words(&s.owner),
        agent: words(&s.agent),
        policy: model::Policy { per_transfer, per_day, max_exposure, max_fee },
        usage: model::Usage { day, sent_today, exposure, returned, transfers },
        frozen: s.frozen,
    }
}

/// `status()` shows a new day at once, but stores it only with the next write.
fn shown(s: &State, now: Ledger) -> State {
    State { usage: model::usage_now(s, now), ..*s }
}

/// The treasury under test: the wasm takes the place of the native code.
fn world() -> World {
    let w = World::new();
    if let Ok(path) = std::env::var("TREASURY_WASM") {
        let args = (
            w.owner.hash(&w.env),
            w.agent.hash(&w.env),
            w.usdc.clone(),
            w.messenger.clone(),
            POLICY,
        );
        w.env.register_at(&w.id, std::fs::read(path).unwrap().as_slice(), args);
    }
    // Circle knows both destinations and has no limit of its own, so that ours decide.
    let circle = circle::SetupClient::new(&w.env, &w.messenger).mock_all_auths();
    circle.add_remote_token_messenger(&7, &BytesN::from_array(&w.env, &ON_BASE));
    circle.set_max_burn_amount_per_message(&w.usdc, &MAX);
    w.env.set_auths(&[]);
    w
}

/// The two destinations in play: the approved Base wallet and a stranger's.
fn destination(w: &World, i: usize) -> (u32, BytesN<32>) {
    [(BASE, w.base_wallet.clone()), (7, BytesN::from_array(&w.env, &[0xEE; 32]))][i].clone()
}

fn flag(b: bool) -> u8 {
    b as u8
}

#[test]
fn contract_and_model_agree_on_every_step() {
    let seeds = std::env::var("SEEDS").map_or(2u64, |s| s.parse().unwrap());
    let steps = 250;
    let (mut trace, mut tally, mut count) = (String::new(), BTreeMap::new(), 0);
    let keys: StdVec<Key> = (0..8).map(|i| Key::new(i + 1)).collect();
    for seed in 1..=seeds {
        let mut r = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut w = world();
        let ids: StdVec<BytesN<32>> = keys.iter().map(|k| k.hash(&w.env)).collect();
        let id = |k: model::Key| ids.iter().position(|h| words(h) == k).unwrap() + 1;
        // `world` made owner = key 1, agent = key 2 and approved the Base wallet.
        let (mut owner, mut agent) = (0usize, 1usize);
        let mut approved = [true, false];
        let p = POLICY;
        let first =
            Ledger { timestamp: w.env.ledger().timestamp(), sequence: w.env.ledger().sequence() };
        let policy = model::Policy {
            per_transfer: p.per_transfer,
            per_day: p.per_day,
            max_exposure: p.max_exposure,
            max_fee: p.max_fee,
        };
        let mut m = model::init(words(&ids[0]), words(&ids[1]), policy, first).unwrap();
        assert_eq!(state(&w.client().status()), m);
        writeln!(
            trace,
            "init 1 2 {} {} {} {} {} {}",
            p.per_transfer, p.per_day, p.max_exposure, p.max_fee, first.timestamp, first.sequence
        )
        .unwrap();
        writeln!(trace, "dest 1 0 1 {} {} 0 -", first.timestamp, first.sequence).unwrap();
        // Half of the runs have enough money for amounts near i128::MAX.
        let rich = seed % 2 == 0;
        for i in 0..steps {
            count += 1;
            let at = format!("seed {seed} step {i}");
            if rich && w.balance() < MAX10 {
                let more = MAX - w.balance();
                StellarAssetClient::new(&w.env, &w.usdc).mock_all_auths().mint(&w.id, &more);
                w.env.set_auths(&[]);
            }
            // Jump straight to a state no run of this length could reach.
            if r.one_in(25) {
                let near = [0, 1, 10, 5 * USDC, MAX - 10, MAX - 9, MAX - 1, MAX];
                let (near, last) =
                    if r.one_in(3) { (&near[..], u64::MAX) } else { (&near[..4], 0) };
                let u = Usage {
                    day: r.pick(&[m.usage.day, w.env.ledger().timestamp() / 86_400, 0, u64::MAX]),
                    sent_today: r.pick(near),
                    exposure: r.pick(near),
                    returned: r.pick(near),
                    transfers: r.pick(&[m.usage.transfers, 0, last, last.saturating_sub(1)]),
                };
                let Usage { day, sent_today, exposure, returned, transfers } = u;
                m.usage = model::Usage { day, sent_today, exposure, returned, transfers };
                w.env.as_contract(&w.id, || w.env.storage().instance().set(&DataKey::Usage, &u));
                writeln!(trace, "poke {day} {sent_today} {exposure} {returned} {transfers}")
                    .unwrap();
            }
            if r.one_in(5) {
                let by = r.pick(&[1, 5, 86_399, 86_400, 200_000]);
                let jump = r.pick(&[0, 86_399, 86_400, u64::MAX, u64::MAX - 86_400]);
                let set = r.one_in(12);
                w.env.ledger().with_mut(|l| {
                    l.timestamp = if set { jump } else { l.timestamp.wrapping_add(by) };
                    l.sequence_number += r.below(3) as u32;
                });
            }
            let now = Ledger {
                timestamp: w.env.ledger().timestamp(),
                sequence: w.env.ledger().sequence(),
            };
            let auth = !r.one_in(8);
            // Refused owner calls are signed by the agent, or by nobody.
            let by = if auth { owner } else { agent };
            let nobody = !auth && r.one_in(2);
            let sign = |f: &str, args: Vec<Val>| {
                w.env.set_auths(&[]);
                if !nobody {
                    w.auth(&keys[by], f, args);
                }
            };
            let c = w.client();
            let (name, op, got, line): (&str, Option<Op>, Outcome, String) = match r.below(23) {
                0..=10 => {
                    let left_today =
                        m.policy.per_day.saturating_sub(model::usage_now(&m, now).sent_today);
                    let left_out = m.policy.max_exposure.saturating_sub(m.usage.exposure);
                    let amount = match r.below(12) {
                        0 => r.pick(&[MIN, MIN + 8, MAX, MAX10, -10, -1, 0, 1, 9, 10, 11]),
                        1 => m.policy.per_transfer,
                        2 => m.policy.per_transfer.saturating_add(10),
                        3 => left_today,
                        4 => left_today.saturating_add(10),
                        5 => left_out,
                        6 => left_out.saturating_add(10),
                        7 => MAX10,
                        _ => r.below(120 * 1_000_000) as i128 * 10,
                    };
                    let amount = if r.one_in(10) { amount } else { amount / 10 * 10 };
                    let max_fee = match r.below(20) {
                        0 => r.pick(&[MIN, MAX, -1, 0, 1]),
                        1 => m.policy.max_fee,
                        2 => m.policy.max_fee.saturating_add(1),
                        3 => amount / 10,
                        4 => amount / 10 + 1,
                        5 => amount.saturating_sub(1),
                        _ => FEE,
                    };
                    let max_fee = if r.one_in(10) { max_fee } else { max_fee / 10 * 10 };
                    let d = r.one_in(8) as usize;
                    let (domain, recipient) = destination(&w, d);
                    let sequence = if r.one_in(15) {
                        m.usage.transfers.wrapping_add(r.pick(&[1, u64::MAX]))
                    } else {
                        m.usage.transfers
                    };
                    let valid_until = if r.one_in(10) {
                        r.pick(&[0, now.sequence - 1, now.sequence + 721, u32::MAX - 1, u32::MAX])
                    } else {
                        r.pick(&[
                            now.sequence,
                            now.sequence + 60,
                            now.sequence + 719,
                            now.sequence + 720,
                        ])
                    };
                    let reason = Symbol::new(&w.env, "low_balance");
                    let t = Transfer {
                        amount,
                        domain,
                        recipient: recipient.clone(),
                        max_fee,
                        reason,
                        sequence,
                        valid_until,
                    };
                    let k = if r.one_in(15) { r.below(8) as usize } else { agent };
                    let signed = !r.one_in(15);
                    let mut s = w.sign_transfer(&keys[k], &t);
                    if !signed {
                        let mut bytes = s.signature.to_array();
                        bytes[r.below(3000) as usize] ^= 1;
                        s.signature = BytesN::from_array(&w.env, &bytes);
                    }
                    // The token needs the money to be there. Circle can also be closed.
                    let closed = r.one_in(15);
                    let gate = circle::SetupClient::new(&w.env, &w.messenger);
                    if closed {
                        gate.mock_all_auths().pause();
                    }
                    // The owner gave Circle's contract an allowance by hand.
                    let in_use = r.one_in(15);
                    let usdc = TokenClient::new(&w.env, &w.usdc);
                    let allow = |amount: i128| {
                        let until = now.sequence + 100;
                        usdc.mock_all_auths().approve(&w.id, &w.messenger, &amount, &until)
                    };
                    if in_use {
                        allow(5);
                    }
                    let external_ok = amount <= w.balance() && !closed;
                    let transfer = model::Transfer { amount, max_fee, sequence, valid_until };
                    let op = Op::Bridge {
                        key: words(&ids[k]),
                        signed,
                        transfer,
                        approved: approved[d],
                        in_use,
                        external_ok,
                    };
                    w.env.set_auths(&[]);
                    let got = answer(c.try_bridge(&t, &s));
                    if closed {
                        gate.mock_all_auths().unpause();
                    }
                    assert_eq!(usdc.allowance(&w.id, &w.messenger), in_use as i128 * 5, "{at}");
                    if in_use {
                        allow(0);
                    }
                    let line = format!(
                        "bridge {} {} {amount} {d} {max_fee} {sequence} {valid_until} {} {}",
                        k + 1,
                        flag(signed),
                        flag(in_use),
                        flag(external_ok)
                    );
                    ("bridge", Some(op), got, line)
                }
                11..=13 => {
                    let u = m.usage;
                    let burned = u.returned.saturating_add(u.exposure);
                    let total = match r.below(8) {
                        0 => r.pick(&[MIN, MAX, -1, 0, 1]),
                        1 => u.returned,
                        2 => burned,
                        3 => burned.saturating_add(1),
                        4 => u.returned.saturating_add(1),
                        _ => u.returned.saturating_add(r.below(60 * 10_000_000) as i128),
                    };
                    sign("record_return", (total,).into_val(&w.env));
                    let got = answer(c.try_record_return(&total));
                    (
                        "record_return",
                        Some(Op::RecordReturn { auth, total }),
                        got,
                        format!("return {} {total}", flag(auth)),
                    )
                }
                14 => {
                    let limits = [
                        0,
                        50 * USDC,
                        100 * USDC,
                        250 * USDC,
                        1_000 * USDC,
                        1_000 * USDC,
                        9_000 * USDC,
                        9_000 * USDC,
                        MAX,
                        MAX,
                        MAX,
                        MAX10,
                    ];
                    let mut l = [
                        r.pick(&limits),
                        r.pick(&limits),
                        r.pick(&limits),
                        r.pick(&[0, FEE, USDC, USDC, USDC, USDC, USDC, MAX]),
                    ];
                    if r.one_in(5) {
                        l[r.below(4) as usize] = r.pick(&[-1, MIN]);
                    }
                    let [per_transfer, per_day, max_exposure, max_fee] = l;
                    let p = Policy { per_transfer, per_day, max_exposure, max_fee };
                    sign("set_policy", (p.clone(),).into_val(&w.env));
                    let got = answer(c.try_set_policy(&p));
                    let policy = model::Policy { per_transfer, per_day, max_exposure, max_fee };
                    (
                        "set_policy",
                        Some(Op::SetPolicy { auth, policy }),
                        got,
                        format!(
                            "policy {} {per_transfer} {per_day} {max_exposure} {max_fee}",
                            flag(auth)
                        ),
                    )
                }
                15 | 16 => {
                    let frozen = r.one_in(8);
                    sign("set_frozen", (frozen,).into_val(&w.env));
                    let got = done(c.try_set_frozen(&frozen).is_ok());
                    (
                        "set_frozen",
                        Some(Op::SetFrozen { auth, frozen }),
                        got,
                        format!("frozen {} {}", flag(auth), flag(frozen)),
                    )
                }
                17 | 18 => {
                    let valid_until = if r.one_in(4) {
                        r.pick(&[0, now.sequence - 1, now.sequence + 721, u32::MAX])
                    } else {
                        r.pick(&[now.sequence, now.sequence + 60, now.sequence + 720])
                    };
                    let k = if r.one_in(6) { r.below(8) as usize } else { agent };
                    let signed = !r.one_in(6);
                    // A bad signature is a good one for another ledger.
                    let s =
                        w.sign_freeze(&keys[k], if signed { valid_until } else { valid_until ^ 1 });
                    w.env.set_auths(&[]);
                    let got = answer(c.try_freeze(&valid_until, &s));
                    let op = Op::Freeze { key: words(&ids[k]), signed, valid_until };
                    (
                        "freeze",
                        Some(op),
                        got,
                        format!("freeze {} {} {valid_until}", k + 1, flag(signed)),
                    )
                }
                19 => {
                    let new = r.below(8) as usize;
                    sign("set_agent", (ids[new].clone(),).into_val(&w.env));
                    let got = answer(c.try_set_agent(&ids[new]));
                    if got == Outcome::Ok {
                        agent = new;
                    }
                    (
                        "set_agent",
                        Some(Op::SetAgent { auth, agent: words(&ids[new]) }),
                        got,
                        format!("agent {} {}", flag(auth), new + 1),
                    )
                }
                20 => {
                    let new = r.below(8) as usize;
                    let proof_ok = !r.one_in(5);
                    let message = w.id.clone().to_xdr(&w.env).iter().collect::<StdVec<u8>>();
                    // A bad proof is a good one from another key.
                    let signer = if proof_ok { new } else { (new + 1) % 8 };
                    let public = BytesN::from_array(&w.env, &keys[new].public());
                    let proof = BytesN::from_array(
                        &w.env,
                        &keys[signer].sign(&message, OWNER_PROOF_CONTEXT),
                    );
                    sign("set_owner", (public.clone(), proof.clone()).into_val(&w.env));
                    let got = answer(c.try_set_owner(&public, &proof));
                    if got == Outcome::Ok {
                        owner = new;
                    }
                    (
                        "set_owner",
                        Some(Op::SetOwner { auth, owner: words(&ids[new]), proof_ok }),
                        got,
                        format!("owner {} {} {}", flag(auth), new + 1, flag(proof_ok)),
                    )
                }
                21 => {
                    let usdc = TokenClient::new(&w.env, &w.usdc);
                    let coin = StellarAssetClient::new(&w.env, &w.usdc);
                    let (had, to) = (w.balance(), Address::generate(&w.env));
                    if r.one_in(4) {
                        let away = Address::generate(&w.env);
                        usdc.mock_all_auths().transfer(&w.id, &away, &had);
                    }
                    // Circle can freeze the balance.
                    let external_ok = !r.one_in(4);
                    coin.mock_all_auths().set_authorized(&w.id, &external_ok);
                    let balance = w.balance();
                    sign("withdraw_all", (to.clone(),).into_val(&w.env));
                    let got = answer(c.try_withdraw_all(&to));
                    let paid = if got == Outcome::Ok { balance } else { 0 };
                    assert_eq!((w.balance(), usdc.balance(&to)), (balance - paid, paid), "{at}");
                    coin.mock_all_auths().set_authorized(&w.id, &true);
                    coin.mock_all_auths().mint(&w.id, &(had - w.balance()));
                    (
                        "withdraw_all",
                        Some(Op::WithdrawAll { auth, balance, external_ok }),
                        got,
                        format!("withdraw {} {balance} {}", flag(auth), flag(external_ok)),
                    )
                }
                _ => {
                    let d = r.below(2) as usize;
                    let yes = r.below(4) != 0;
                    let (domain, recipient) = destination(&w, d);
                    sign("set_destination", (domain, recipient.clone(), yes).into_val(&w.env));
                    let got = done(c.try_set_destination(&domain, &recipient, &yes).is_ok());
                    assert_eq!(got == Outcome::Ok, auth, "{at}");
                    if auth {
                        approved[d] = yes;
                    }
                    ("set_destination", None, got, format!("dest {} {d} {}", flag(auth), flag(yes)))
                }
            };
            w.env.set_auths(&[]);
            if let Some(op) = op {
                let want = model::step(&mut m, now, op);
                assert_eq!(got, seen(want), "{at}: {op:?} on {m:?} at {now:?}");
                *tally.entry(format!("{name:<14} {want:?}")).or_insert(0u32) += 1;
            } else {
                *tally.entry(format!("{name:<14} {got:?}")).or_insert(0u32) += 1;
            }
            let after = state(&w.client().status());
            assert_eq!(after, shown(&m, now), "{at}: {line}");
            for (d, yes) in approved.into_iter().enumerate() {
                let (domain, recipient) = destination(&w, d);
                assert_eq!(w.client().is_approved(&domain, &recipient), yes, "{at}: {line}");
            }
            // The contract's own answer and state, for the Lean model.
            let (u, p) = (after.usage, after.policy);
            writeln!(
                trace,
                "{line} {} {} {} {} {} {} {} {} {} {} {} {} {} {} {} {} {}",
                now.timestamp,
                now.sequence,
                code(got),
                id(after.owner),
                id(after.agent),
                p.per_transfer,
                p.per_day,
                p.max_exposure,
                p.max_fee,
                u.day,
                u.sent_today,
                u.exposure,
                u.returned,
                u.transfers,
                flag(after.frozen),
                flag(approved[0]),
                flag(approved[1]),
            )
            .unwrap();
            w.owner = Key::new(owner as u8 + 1);
            w.agent = Key::new(agent as u8 + 1);
        }
    }
    println!("{count} random calls, contract and model agree on every result and state");
    for (k, n) in &tally {
        println!("{n:>6}  {k}");
    }
    if let Ok(path) = std::env::var("TRACE") {
        std::fs::write(path, trace).unwrap();
    }
}

/// The constructor refuses the same policies and keys as the model.
#[test]
fn contract_and_model_agree_on_the_constructor() {
    let edge = [MIN, -1, 0, 1, MAX];
    let mut refused = 0;
    for i in 0..4 * edge.len() + 1 {
        let env = Env::default();
        env.ledger().set_timestamp(u64::MAX);
        let mut l = [1i128; 4];
        let same_keys = i == 4 * edge.len();
        if !same_keys {
            l[i / edge.len()] = edge[i % edge.len()];
        }
        let [per_transfer, per_day, max_exposure, max_fee] = l;
        let (a, b) = (
            BytesN::from_array(&env, &[1; 32]),
            BytesN::from_array(&env, &[if same_keys { 1 } else { 2 }; 32]),
        );
        let address = Address::generate(&env);
        let policy = model::Policy { per_transfer, per_day, max_exposure, max_fee };
        let now = Ledger { timestamp: u64::MAX, sequence: 0 };
        let want = model::init(words(&a), words(&b), policy, now);
        let args = (
            a,
            b,
            address.clone(),
            address,
            Policy { per_transfer, per_day, max_exposure, max_fee },
        );
        let got = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let id = match std::env::var("TREASURY_WASM") {
                Ok(path) => env.register(std::fs::read(path).unwrap().as_slice(), args),
                Err(_) => env.register(Treasury, args),
            };
            state(&TreasuryClient::new(&env, &id).status())
        }));
        assert_eq!(got.ok(), want.ok(), "{l:?}");
        refused += want.is_err() as u32;
    }
    println!("{} constructor calls agree, {refused} refused by both", 4 * edge.len() + 1);
}
