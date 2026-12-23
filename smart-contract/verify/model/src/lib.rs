//! Pure model of `treasury/src/lib.rs`: same checks, same order, same arithmetic.
//! What the host decides (signatures, storage of destinations, other contracts)
//! comes in as a `bool`. `+` that the contract would abort on is `checked_add` here.

#[cfg(kani)]
mod proofs;

pub const CCTP_UNIT: i128 = 10;
pub const MAX_VALID_LEDGERS: u32 = 720;
pub const SECONDS_PER_DAY: u64 = 86_400;

/// SHA-256 of a public key.
pub type Key = [u128; 2];

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    UnknownSigner = 101,
    StaleTransfer = 102,
    Frozen = 103,
    InvalidAmount = 104,
    DestinationNotApproved = 105,
    FeeTooHigh = 106,
    OverTransferLimit = 107,
    OverDailyLimit = 108,
    OverExposureLimit = 109,
    InvalidPolicy = 110,
    KeysMustDiffer = 111,
    AllowanceInUse = 112,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Outcome {
    Ok,
    Err(Error),
    /// The host aborts: bad signature, missing owner authorization, or a failed
    /// call to the token or the messenger.
    Trap,
    /// `overflow-checks` aborts.
    Overflow,
}
use Outcome::{Err, Ok, Overflow, Trap};

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub per_transfer: i128,
    pub per_day: i128,
    pub max_exposure: i128,
    pub max_fee: i128,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct Usage {
    pub day: u64,
    pub sent_today: i128,
    pub exposure: i128,
    pub returned: i128,
    pub transfers: u64,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct State {
    pub owner: Key,
    pub agent: Key,
    pub policy: Policy,
    pub usage: Usage,
    pub frozen: bool,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct Transfer {
    pub amount: i128,
    pub max_fee: i128,
    pub sequence: u64,
    pub valid_until: u32,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct Ledger {
    pub timestamp: u64,
    pub sequence: u32,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Op {
    /// `approved`: the destination is on the list. `in_use`: the messenger still has
    /// an allowance. `external_ok`: the token and the messenger accept the burn.
    Bridge {
        key: Key,
        signed: bool,
        transfer: Transfer,
        approved: bool,
        in_use: bool,
        external_ok: bool,
    },
    RecordReturn {
        auth: bool,
        total: i128,
    },
    SetPolicy {
        auth: bool,
        policy: Policy,
    },
    SetFrozen {
        auth: bool,
        frozen: bool,
    },
    Freeze {
        key: Key,
        signed: bool,
        valid_until: u32,
    },
    SetAgent {
        auth: bool,
        agent: Key,
    },
    SetOwner {
        auth: bool,
        owner: Key,
        proof_ok: bool,
    },
    /// `balance`: the USDC in the treasury. `external_ok`: the token moves it.
    WithdrawAll {
        auth: bool,
        balance: i128,
        external_ok: bool,
    },
}

pub fn init(owner: Key, agent: Key, policy: Policy, now: Ledger) -> Result<State, Error> {
    match refuse_init(owner, agent, &policy) {
        Some(e) => Result::Err(e),
        None => Result::Ok(new_state(owner, agent, policy, now)),
    }
}

/// `init` in two halves, because CBMC 6.11 with z3 reports false failures for its
/// large `Result`.
pub fn refuse_init(owner: Key, agent: Key, policy: &Policy) -> Option<Error> {
    if owner == agent {
        return Some(Error::KeysMustDiffer);
    }
    check_policy(policy)
}

pub fn new_state(owner: Key, agent: Key, policy: Policy, now: Ledger) -> State {
    let day = now.timestamp / SECONDS_PER_DAY;
    let usage = Usage { day, sent_today: 0, exposure: 0, returned: 0, transfers: 0 };
    State { owner, agent, policy, usage, frozen: false }
}

/// A refused or aborted call returns before `*s` is written: the host's rollback.
pub fn step(s: &mut State, now: Ledger, op: Op) -> Outcome {
    match op {
        Op::Bridge { key, signed, transfer, approved, in_use, external_ok } => {
            bridge(s, now, key, signed, transfer, approved, in_use, external_ok)
        }
        Op::RecordReturn { auth, total } => record_return(s, now, auth, total),
        Op::SetPolicy { auth, policy } => {
            if !auth {
                return Trap;
            }
            if let Some(e) = check_policy(&policy) {
                return Err(e);
            }
            s.policy = policy;
            Ok
        }
        Op::SetFrozen { auth, frozen } => {
            if !auth {
                return Trap;
            }
            s.frozen = frozen;
            Ok
        }
        Op::Freeze { key, signed, valid_until } => {
            freeze(s, now.sequence, key, signed, valid_until)
        }
        Op::SetAgent { auth, agent } => {
            if !auth {
                return Trap;
            }
            if agent == s.owner {
                return Err(Error::KeysMustDiffer);
            }
            s.agent = agent;
            Ok
        }
        Op::SetOwner { auth, owner, proof_ok } => {
            if !auth || !proof_ok {
                return Trap;
            }
            if owner == s.agent {
                return Err(Error::KeysMustDiffer);
            }
            s.owner = owner;
            Ok
        }
        Op::WithdrawAll { auth, balance, external_ok } => {
            if !auth {
                return Trap;
            }
            if balance <= 0 {
                return Err(Error::InvalidAmount);
            }
            if !external_ok {
                return Trap;
            }
            Ok
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn bridge(
    s: &mut State,
    now: Ledger,
    key: Key,
    signed: bool,
    transfer: Transfer,
    approved: bool,
    in_use: bool,
    external_ok: bool,
) -> Outcome {
    if key != s.agent {
        return Err(Error::UnknownSigner);
    }
    if !signed {
        return Trap;
    }
    let policy = s.policy;
    let mut usage = usage_now(s, now);
    let Transfer { amount, max_fee, sequence, valid_until } = transfer;

    let now = now.sequence;
    // Plain `-`: Kani proves that it cannot wrap.
    if sequence != usage.transfers || now > valid_until || valid_until - now > MAX_VALID_LEDGERS {
        return Err(Error::StaleTransfer);
    }
    if s.frozen {
        return Err(Error::Frozen);
    }
    if amount <= 0 || amount % CCTP_UNIT != 0 || max_fee % CCTP_UNIT != 0 {
        return Err(Error::InvalidAmount);
    }
    if max_fee < 0 || max_fee > policy.max_fee || max_fee > amount / 10 {
        return Err(Error::FeeTooHigh);
    }
    if !approved {
        return Err(Error::DestinationNotApproved);
    }
    if amount > policy.per_transfer {
        return Err(Error::OverTransferLimit);
    }
    usage.sent_today = match usage.sent_today.checked_add(amount) {
        Some(x) => x,
        None => return Overflow,
    };
    usage.exposure = match usage.exposure.checked_add(amount) {
        Some(x) => x,
        None => return Overflow,
    };
    usage.transfers = match usage.transfers.checked_add(1) {
        Some(x) => x,
        None => return Overflow,
    };
    if usage.sent_today > policy.per_day {
        return Err(Error::OverDailyLimit);
    }
    if usage.exposure > policy.max_exposure {
        return Err(Error::OverExposureLimit);
    }
    if in_use {
        return Err(Error::AllowanceInUse);
    }
    if !external_ok {
        return Trap;
    }
    s.usage = usage;
    Ok
}

fn freeze(s: &mut State, now: u32, key: Key, signed: bool, valid_until: u32) -> Outcome {
    if key != s.agent {
        return Err(Error::UnknownSigner);
    }
    if !signed {
        return Trap;
    }
    if now > valid_until || valid_until - now > MAX_VALID_LEDGERS {
        return Err(Error::StaleTransfer);
    }
    if s.frozen {
        return Err(Error::Frozen);
    }
    s.frozen = true;
    Ok
}

fn record_return(s: &mut State, now: Ledger, auth: bool, total: i128) -> Outcome {
    if !auth {
        return Trap;
    }
    let mut usage = usage_now(s, now);
    // Plain `-`: Kani proves that neither subtraction can overflow.
    if total <= usage.returned || total - usage.returned > usage.exposure {
        return Err(Error::InvalidAmount);
    }
    let amount = total - usage.returned;
    usage.exposure -= amount;
    usage.returned = total;
    s.usage = usage;
    Ok
}

fn check_policy(p: &Policy) -> Option<Error> {
    if p.per_transfer < 0 || p.per_day < 0 || p.max_exposure < 0 || p.max_fee < 0 {
        return Some(Error::InvalidPolicy);
    }
    None
}

pub fn usage_now(s: &State, now: Ledger) -> Usage {
    let day = now.timestamp / SECONDS_PER_DAY;
    let mut usage = s.usage;
    if usage.day != day {
        usage.day = day;
        usage.sent_today = 0;
    }
    usage
}
