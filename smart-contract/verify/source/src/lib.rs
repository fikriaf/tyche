//! Kani: the contract's unmodified source, run on the modelled host in
//! `stub-sdk`, returns what `model` returns and stores what `model` stores, for
//! every input and every state that satisfies the model's invariant.
#[cfg(kani)]
mod proofs {
    use model::{Ledger, Op, Outcome, State};
    use soroban_sdk::{
        model::{host, Approval, Burn, Cursor, Payment, Words},
        Address, BytesN, Env, Symbol,
    };
    use treasury::{Error, Policy, Signature, Transfer, Treasury, Usage};

    // Positions in the contract's `DataKey`.
    const OWNER: usize = 0;
    const AGENT: usize = 1;
    const USDC: usize = 2;
    const MESSENGER: usize = 3;
    const POLICY: usize = 4;
    const USAGE: usize = 5;
    const FROZEN: usize = 6;

    fn put<T: Words>(slot: usize, value: T) {
        let mut to = Cursor::new();
        value.put(&mut to);
        host().slots[slot] = Some(to.words);
    }
    fn take<T: Words>(slot: usize) -> T {
        T::take(&mut Cursor::over(host().slots[slot].unwrap()))
    }

    fn policy(p: model::Policy) -> Policy {
        let model::Policy { per_transfer, per_day, max_exposure, max_fee } = p;
        Policy { per_transfer, per_day, max_exposure, max_fee }
    }
    fn store(s: &State) {
        put::<BytesN<32>>(OWNER, BytesN(s.owner));
        put::<BytesN<32>>(AGENT, BytesN(s.agent));
        put(POLICY, policy(s.policy));
        let model::Usage { day, sent_today, exposure, returned, transfers } = s.usage;
        put(USAGE, Usage { day, sent_today, exposure, returned, transfers });
        put(FROZEN, s.frozen);
    }
    fn load() -> State {
        let Policy { per_transfer, per_day, max_exposure, max_fee } = take(POLICY);
        let Usage { day, sent_today, exposure, returned, transfers } = take(USAGE);
        State {
            owner: take::<BytesN<32>>(OWNER).0,
            agent: take::<BytesN<32>>(AGENT).0,
            policy: model::Policy { per_transfer, per_day, max_exposure, max_fee },
            usage: model::Usage { day, sent_today, exposure, returned, transfers },
            frozen: take(FROZEN),
        }
    }
    fn outcome(r: Result<(), Error>) -> Outcome {
        match r {
            Ok(()) => Outcome::Ok,
            Err(e) => Outcome::Err(match e {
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
            }),
        }
    }

    fn any_policy() -> model::Policy {
        model::Policy {
            per_transfer: kani::any(),
            per_day: kani::any(),
            max_exposure: kani::any(),
            max_fee: kani::any(),
        }
    }

    /// An arbitrary treasury and host. The sign facts are the model's invariant.
    fn any_world() -> (State, Ledger) {
        let s = State {
            owner: kani::any(),
            agent: kani::any(),
            policy: any_policy(),
            usage: model::Usage {
                day: kani::any(),
                sent_today: kani::any(),
                exposure: kani::any(),
                returned: kani::any(),
                transfers: kani::any(),
            },
            frozen: kani::any(),
        };
        kani::assume(s.usage.sent_today >= 0 && s.usage.exposure >= 0 && s.usage.returned >= 0);
        let now = Ledger { timestamp: kani::any(), sequence: kani::any() };
        let h = host();
        h.me = kani::any();
        h.timestamp = now.timestamp;
        h.sequence = now.sequence;
        h.hash = kani::any();
        h.auth_ok = kani::any();
        h.signature_ok = kani::any();
        h.external_ok = kani::any();
        h.balance = kani::any();
        h.allowance = kani::any();
        h.entries = [(kani::any(), kani::any()), (kani::any(), kani::any())];
        kani::assume(h.entries[0].0 != h.entries[1].0);
        store(&s);
        put(USDC, Address(kani::any()));
        put(MESSENGER, Address(kani::any()));
        (s, now)
    }

    fn any_signature() -> Signature {
        Signature { public_key: BytesN(kani::any()), signature: BytesN(kani::any()) }
    }

    /// A transfer to the first tracked destination, with the matching model step.
    fn any_bridge() -> (Transfer, Op) {
        let (domain, recipient): (u32, [u128; 2]) = (kani::any(), kani::any());
        let h = host();
        kani::assume(h.entries[0].0 == [domain as u128, recipient[0], recipient[1], 0, 0]);
        let t = model::Transfer {
            amount: kani::any(),
            max_fee: kani::any(),
            sequence: kani::any(),
            valid_until: kani::any(),
        };
        let transfer = Transfer {
            amount: t.amount,
            domain,
            recipient: BytesN(recipient),
            max_fee: t.max_fee,
            reason: Symbol(kani::any()),
            sequence: t.sequence,
            valid_until: t.valid_until,
        };
        let op = Op::Bridge {
            key: h.hash,
            signed: h.signature_ok,
            transfer: t,
            approved: h.entries[0].1,
            in_use: h.allowance != 0,
            external_ok: h.external_ok,
        };
        (transfer, op)
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn bridge_is_the_model() {
        let (before, now) = any_world();
        let (t, op) = any_bridge();
        let mut after = before;
        let want = model::step(&mut after, now, op);
        kani::assume(want != Outcome::Overflow);
        let h = host();
        h.expect_trap = want == Outcome::Trap;
        let entries = h.entries;
        let (usdc, messenger) = (take::<Address>(USDC).0, take::<Address>(MESSENGER).0);

        let got = outcome(Treasury::bridge(Env, t.clone(), any_signature()));

        kani::cover!(got == Outcome::Ok, "a bridge is accepted");
        assert!(got == want);
        assert!(load() == after);
        assert!(h.entries == entries);
        // Exactly the signed transfer is burned, once, and only when accepted.
        if got == Outcome::Ok {
            let amount = t.amount;
            assert!(h.burns == 1 && h.approvals == 1 && h.events == 1 && h.payments == 0);
            assert!(
                h.burn
                    == Some(Burn {
                        messenger,
                        caller: h.me,
                        amount,
                        domain: t.domain,
                        recipient: t.recipient.0,
                        token: usdc,
                        max_fee: t.max_fee
                    })
            );
            assert!(
                h.approval
                    == Some(Approval {
                        token: usdc,
                        from: h.me,
                        spender: messenger,
                        amount,
                        until: now.sequence
                    })
            );
        } else {
            assert!(h.burns == 0 && h.approvals == 0 && h.events == 0 && h.payments == 0);
        }
    }

    /// Where the model says "overflow", the contract panics and never returns.
    /// `should_panic` accepts any mix of panics and returns, so a return runs into a
    /// null read: not a panic, and so a failure of this proof.
    #[kani::proof]
    #[kani::solver(z3)]
    #[kani::should_panic]
    fn bridge_never_returns_after_overflow() {
        let (before, now) = any_world();
        let (t, op) = any_bridge();
        let mut after = before;
        kani::assume(model::step(&mut after, now, op) == Outcome::Overflow);
        let _ = Treasury::bridge(Env, t, any_signature());
        kani::cover!(true, "bridge returned after an overflow");
        unsafe { core::ptr::null::<u8>().read_volatile() };
    }

    /// Runs any other call and compares it with the model.
    fn same(op: Op, call: impl FnOnce() -> Result<(), Error>) {
        let (before, now) = any_world();
        let op = match op {
            Op::RecordReturn { total, .. } => Op::RecordReturn { auth: host().auth_ok, total },
            Op::SetPolicy { policy, .. } => Op::SetPolicy { auth: host().auth_ok, policy },
            Op::SetFrozen { frozen, .. } => Op::SetFrozen { auth: host().auth_ok, frozen },
            Op::SetAgent { agent, .. } => Op::SetAgent { auth: host().auth_ok, agent },
            Op::Freeze { valid_until, .. } => {
                Op::Freeze { key: host().hash, signed: host().signature_ok, valid_until }
            }
            Op::SetOwner { .. } => Op::SetOwner {
                auth: host().auth_ok,
                owner: host().hash,
                proof_ok: host().signature_ok,
            },
            Op::WithdrawAll { .. } => Op::WithdrawAll {
                auth: host().auth_ok,
                balance: host().balance,
                external_ok: host().external_ok,
            },
            Op::Bridge { .. } => unreachable!(),
        };
        let mut after = before;
        let want = model::step(&mut after, now, op);
        let h = host();
        h.expect_trap = want == Outcome::Trap;
        let entries = h.entries;
        let got = outcome(call());
        kani::cover!(got == Outcome::Ok, "the call succeeds");
        assert!(got == want);
        assert!(load() == after);
        assert!(h.entries == entries && h.burns == 0 && h.approvals == 0);
        // Only `withdraw_all` pays, and only when it succeeds.
        let pays = got == Outcome::Ok && matches!(op, Op::WithdrawAll { .. });
        assert!(h.payments == pays as u32);
    }

    /// Exactly the whole balance, to exactly the signed address.
    #[kani::proof]
    #[kani::solver(z3)]
    fn withdraw_all_is_the_model() {
        let to = Address(kani::any());
        let op = Op::WithdrawAll { auth: true, balance: 0, external_ok: true };
        same(op, || Treasury::withdraw_all(Env, to));
        let h = host();
        if h.payments == 1 {
            let token = take::<Address>(USDC).0;
            assert!(h.payment == Some(Payment { token, from: h.me, to: to.0, amount: h.balance }));
        }
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn record_return_is_the_model() {
        let total = kani::any();
        same(Op::RecordReturn { auth: true, total }, || Treasury::record_return(Env, total));
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn set_policy_is_the_model() {
        let p = any_policy();
        same(Op::SetPolicy { auth: true, policy: p }, || Treasury::set_policy(Env, policy(p)));
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn set_frozen_is_the_model() {
        let frozen = kani::any();
        same(Op::SetFrozen { auth: true, frozen }, || {
            Treasury::set_frozen(Env, frozen);
            Ok(())
        });
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn freeze_is_the_model() {
        let valid_until = kani::any();
        same(Op::Freeze { key: [0; 2], signed: true, valid_until }, || {
            Treasury::freeze(Env, valid_until, any_signature())
        });
        assert!(host().events <= 1);
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn set_agent_is_the_model() {
        let agent = kani::any();
        same(Op::SetAgent { auth: true, agent }, || Treasury::set_agent(Env, BytesN(agent)));
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn set_owner_is_the_model() {
        let op = Op::SetOwner { auth: true, owner: [0; 2], proof_ok: true };
        same(op, || Treasury::set_owner(Env, BytesN(kani::any()), BytesN(kani::any())));
    }

    /// Changes one destination, and nothing else.
    #[kani::proof]
    #[kani::solver(z3)]
    fn set_destination_changes_only_that_destination() {
        let (before, _) = any_world();
        let (domain, recipient, approved): (u32, [u128; 2], bool) =
            (kani::any(), kani::any(), kani::any());
        let h = host();
        kani::assume(h.entries[0].0 == [domain as u128, recipient[0], recipient[1], 0, 0]);
        let other = h.entries[1];
        h.expect_trap = !h.auth_ok;
        Treasury::set_destination(Env, domain, BytesN(recipient), approved);
        kani::cover!(true, "the call succeeds");
        assert!(h.auth_ok);
        assert!(Treasury::is_approved(Env, domain, BytesN(recipient)) == approved);
        assert!(h.entries[1] == other);
        assert!(load() == before && h.burns == 0 && h.approvals == 0);
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn constructor_is_the_model() {
        let (_, now) = any_world();
        host().slots = [None; 7];
        let (owner, agent, p) = (kani::any(), kani::any(), any_policy());
        let (usdc, messenger) = (Address(kani::any()), Address(kani::any()));
        let got =
            Treasury::__constructor(Env, BytesN(owner), BytesN(agent), usdc, messenger, policy(p));
        kani::cover!(got.is_ok(), "a treasury can be created");
        match (outcome(got), model::refuse_init(owner, agent, &p)) {
            (Outcome::Ok, None) => {
                assert!(load() == model::new_state(owner, agent, p, now));
                assert!(take::<Address>(USDC) == usdc && take::<Address>(MESSENGER) == messenger);
                assert!(host().events == 3);
            }
            (Outcome::Err(got), Some(want)) => assert!(got == want && host().slots == [None; 7]),
            _ => panic!("one accepts and the other refuses"),
        }
    }

    #[kani::proof]
    #[kani::solver(z3)]
    fn status_shows_the_model() {
        let (s, now) = any_world();
        let got = Treasury::status(Env);
        assert!(got.owner.0 == s.owner && got.agent.0 == s.agent && got.frozen == s.frozen);
        assert!(got.policy == policy(s.policy));
        let model::Usage { day, sent_today, exposure, returned, transfers } =
            model::usage_now(&s, now);
        assert!(got.usage == Usage { day, sent_today, exposure, returned, transfers });
        assert!(load() == s);
    }
}
