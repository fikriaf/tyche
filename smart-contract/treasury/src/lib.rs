//! A USDC treasury that is its own account and accepts only ML-DSA-65
//! (post-quantum) signatures.
//!
//! * The **owner** key can do anything the account can do.
//! * The **agent** key can only call [`Treasury::bridge`], which sends USDC to
//!   approved addresses on other chains within limits this contract enforces.
//!
//! Money on other chains is no longer protected by ML-DSA, so `max_exposure`
//! caps how much of it can be out there at once.
#![no_std]
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    token::TokenClient,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// FIPS 204 context strings. Signers must use exactly these bytes.
pub const AUTH_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/auth";
pub const OWNER_PROOF_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/new-owner";

/// Circle's version 0 forwarding hook: Circle submits the mint on the other chain.
const FORWARD_HOOK: &[u8; 32] = b"cctp-forward\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0";
const STANDARD_FINALITY: u32 = 2000;
/// CCTP moves 6 decimals and Stellar USDC has 7, so the last digit must be zero.
const CCTP_UNIT: i128 = 10;

const SECONDS_PER_DAY: u64 = 86_400;
const LEDGERS_PER_DAY: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * LEDGERS_PER_DAY;
const TTL_EXTEND_TO: u32 = 90 * LEDGERS_PER_DAY;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    UnknownSigner = 1,
    NotPermitted = 2,
    Frozen = 3,
    InvalidAmount = 4,
    DestinationNotApproved = 5,
    FeeTooHigh = 6,
    OverTransferLimit = 7,
    OverDailyLimit = 8,
    OverExposureLimit = 9,
    InvalidPolicy = 10,
    KeysMustDiffer = 11,
}

/// All amounts are in Stellar USDC units (7 decimals).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub per_transfer: i128,
    /// Per UTC day, so up to twice this can move around midnight.
    pub per_day: i128,
    /// Most USDC that may sit on other chains at once.
    pub max_exposure: i128,
    /// Highest bridge fee the agent may accept per transfer.
    pub max_fee: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Usage {
    pub day: u64,
    pub sent_today: i128,
    pub exposure: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    /// SHA-256 of the owner's ML-DSA-65 public key.
    pub owner: BytesN<32>,
    /// SHA-256 of the agent's ML-DSA-65 public key.
    pub agent: BytesN<32>,
    pub usdc: Address,
    pub messenger: Address,
    pub policy: Policy,
    pub usage: Usage,
    pub frozen: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    pub public_key: BytesN<1952>,
    pub signature: BytesN<3309>,
}

#[contracttype]
enum DataKey {
    Owner,
    Agent,
    Usdc,
    Messenger,
    Policy,
    Usage,
    Frozen,
    Destination(u32, BytesN<32>),
}

#[contractevent]
pub struct Bridged {
    #[topic]
    pub domain: u32,
    #[topic]
    pub recipient: BytesN<32>,
    pub amount: i128,
    pub max_fee: i128,
    pub reason: Symbol,
}

#[contractevent]
pub struct PolicySet {
    pub policy: Policy,
}

#[contractevent]
pub struct DestinationSet {
    #[topic]
    pub domain: u32,
    #[topic]
    pub recipient: BytesN<32>,
    pub approved: bool,
}

#[contractevent]
pub struct FrozenSet {
    pub frozen: bool,
}

#[contractevent]
pub struct ReturnRecorded {
    pub amount: i128,
    pub exposure: i128,
}

#[contractevent]
pub struct AgentSet {
    pub agent: BytesN<32>,
}

#[contractevent]
pub struct OwnerSet {
    pub owner: BytesN<32>,
}

/// The one function used from Circle's `TokenMessengerMinter`.
#[contractclient(name = "MessengerClient")]
pub trait Messenger {
    #[allow(clippy::too_many_arguments)]
    fn deposit_for_burn_with_hook(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
        hook_data: Bytes,
    );
}

#[contract]
pub struct Treasury;

#[contractimpl]
impl Treasury {
    /// `owner` and `agent` are SHA-256 hashes of ML-DSA-65 public keys. A wrong
    /// `owner` hash cannot be fixed later, so test it before funding.
    pub fn __constructor(
        env: Env,
        owner: BytesN<32>,
        agent: BytesN<32>,
        usdc: Address,
        messenger: Address,
        policy: Policy,
    ) -> Result<(), Error> {
        if owner == agent {
            return Err(Error::KeysMustDiffer);
        }
        check_policy(&policy)?;
        let store = env.storage().instance();
        store.set(&DataKey::Owner, &owner);
        store.set(&DataKey::Agent, &agent);
        store.set(&DataKey::Usdc, &usdc);
        store.set(&DataKey::Messenger, &messenger);
        store.set(&DataKey::Policy, &policy);
        store.set(&DataKey::Frozen, &false);
        Ok(())
    }

    /// Burn USDC here so Circle mints it for `recipient` on another chain.
    /// Agent or owner.
    pub fn bridge(
        env: Env,
        amount: i128,
        domain: u32,
        recipient: BytesN<32>,
        max_fee: i128,
        reason: Symbol,
    ) -> Result<(), Error> {
        authorize(&env);
        let store = env.storage().instance();
        let policy: Policy = get(&env, &DataKey::Policy);

        if get::<bool>(&env, &DataKey::Frozen) {
            return Err(Error::Frozen);
        }
        if amount <= 0 || amount % CCTP_UNIT != 0 {
            return Err(Error::InvalidAmount);
        }
        if max_fee < 0 || max_fee > policy.max_fee || max_fee >= amount {
            return Err(Error::FeeTooHigh);
        }
        if !Self::is_approved(env.clone(), domain, recipient.clone()) {
            return Err(Error::DestinationNotApproved);
        }
        env.storage().persistent().extend_ttl(
            &DataKey::Destination(domain, recipient.clone()),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );
        if amount > policy.per_transfer {
            return Err(Error::OverTransferLimit);
        }
        let mut usage = usage_now(&env);
        usage.sent_today += amount;
        usage.exposure += amount;
        if usage.sent_today > policy.per_day {
            return Err(Error::OverDailyLimit);
        }
        if usage.exposure > policy.max_exposure {
            return Err(Error::OverExposureLimit);
        }
        store.set(&DataKey::Usage, &usage);

        let me = env.current_contract_address();
        let usdc: Address = get(&env, &DataKey::Usdc);
        let messenger: Address = get(&env, &DataKey::Messenger);
        // The allowance dies with this ledger, so nothing is left to abuse.
        TokenClient::new(&env, &usdc).approve(&me, &messenger, &amount, &env.ledger().sequence());
        MessengerClient::new(&env, &messenger).deposit_for_burn_with_hook(
            &me,
            &amount,
            &domain,
            &recipient,
            &usdc,
            &BytesN::from_array(&env, &[0; 32]),
            &max_fee,
            &STANDARD_FINALITY,
            &Bytes::from_array(&env, FORWARD_HOOK),
        );

        Bridged { domain, recipient, amount, max_fee, reason }.publish(&env);
        Ok(())
    }

    /// Owner only.
    pub fn set_policy(env: Env, policy: Policy) -> Result<(), Error> {
        authorize(&env);
        check_policy(&policy)?;
        env.storage().instance().set(&DataKey::Policy, &policy);
        PolicySet { policy }.publish(&env);
        Ok(())
    }

    /// Owner only. Approve or remove an address on another chain.
    pub fn set_destination(env: Env, domain: u32, recipient: BytesN<32>, approved: bool) {
        authorize(&env);
        let key = DataKey::Destination(domain, recipient.clone());
        if approved {
            env.storage().persistent().set(&key, &true);
        } else {
            env.storage().persistent().remove(&key);
        }
        DestinationSet { domain, recipient, approved }.publish(&env);
    }

    /// Owner only. Stops `bridge`; the owner can still withdraw.
    pub fn set_frozen(env: Env, frozen: bool) {
        authorize(&env);
        env.storage().instance().set(&DataKey::Frozen, &frozen);
        FrozenSet { frozen }.publish(&env);
    }

    /// Owner only. Free up exposure after money came back or was spent. The
    /// contract cannot see other chains, so it relies on the owner here.
    pub fn record_return(env: Env, amount: i128) -> Result<(), Error> {
        authorize(&env);
        let mut usage = usage_now(&env);
        if amount <= 0 || amount > usage.exposure {
            return Err(Error::InvalidAmount);
        }
        usage.exposure -= amount;
        env.storage().instance().set(&DataKey::Usage, &usage);
        ReturnRecorded { amount, exposure: usage.exposure }.publish(&env);
        Ok(())
    }

    /// Owner only.
    pub fn set_agent(env: Env, agent: BytesN<32>) -> Result<(), Error> {
        authorize(&env);
        if agent == get::<BytesN<32>>(&env, &DataKey::Owner) {
            return Err(Error::KeysMustDiffer);
        }
        env.storage().instance().set(&DataKey::Agent, &agent);
        AgentSet { agent }.publish(&env);
        Ok(())
    }

    /// Owner only. `proof` is the new key's signature over this contract's
    /// address, so a mistyped key cannot lock the treasury.
    pub fn set_owner(env: Env, public_key: BytesN<1952>, proof: BytesN<3309>) -> Result<(), Error> {
        authorize(&env);
        env.crypto().ml_dsa_65_verify(
            &public_key,
            &env.current_contract_address().to_xdr(&env),
            &proof,
            &Bytes::from_slice(&env, OWNER_PROOF_CONTEXT),
        );
        let owner = key_hash(&env, &public_key);
        if owner == get::<BytesN<32>>(&env, &DataKey::Agent) {
            return Err(Error::KeysMustDiffer);
        }
        env.storage().instance().set(&DataKey::Owner, &owner);
        OwnerSet { owner }.publish(&env);
        Ok(())
    }

    pub fn status(env: Env) -> Status {
        Status {
            owner: get(&env, &DataKey::Owner),
            agent: get(&env, &DataKey::Agent),
            usdc: get(&env, &DataKey::Usdc),
            messenger: get(&env, &DataKey::Messenger),
            policy: get(&env, &DataKey::Policy),
            usage: usage_now(&env),
            frozen: get(&env, &DataKey::Frozen),
        }
    }

    pub fn is_approved(env: Env, domain: u32, recipient: BytesN<32>) -> bool {
        env.storage().persistent().has(&DataKey::Destination(domain, recipient))
    }
}

#[contractimpl]
impl CustomAccountInterface for Treasury {
    type Signature = Signature;
    type Error = Error;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let me = env.current_contract_address();
        let signer = key_hash(&env, &signature.public_key);
        if signer == get::<BytesN<32>>(&env, &DataKey::Agent) {
            let bridge = Symbol::new(&env, "bridge");
            for context in auth_contexts.iter() {
                match context {
                    Context::Contract(c) if c.contract == me && c.fn_name == bridge => {}
                    _ => return Err(Error::NotPermitted),
                }
            }
        } else if signer != get::<BytesN<32>>(&env, &DataKey::Owner) {
            return Err(Error::UnknownSigner);
        }

        // The older credential format leaves the account address out of the
        // payload. Signing it too stops reuse on another treasury with this key.
        let mut message: Bytes = signature_payload.into();
        message.append(&me.to_xdr(&env));
        // Traps when the signature is invalid.
        env.crypto().ml_dsa_65_verify(
            &signature.public_key,
            &message,
            &signature.signature,
            &Bytes::from_slice(&env, AUTH_CONTEXT),
        );
        Ok(())
    }
}

/// Runs `__check_auth` above, which decides what each key may call.
fn authorize(env: &Env) {
    env.current_contract_address().require_auth();
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn get<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey) -> T {
    env.storage().instance().get(key).unwrap()
}

fn key_hash(env: &Env, public_key: &BytesN<1952>) -> BytesN<32> {
    env.crypto().sha256(public_key.as_ref()).into()
}

fn check_policy(p: &Policy) -> Result<(), Error> {
    if p.per_transfer < 0 || p.per_day < 0 || p.max_exposure < 0 || p.max_fee < 0 {
        return Err(Error::InvalidPolicy);
    }
    Ok(())
}

fn usage_now(env: &Env) -> Usage {
    let day = env.ledger().timestamp() / SECONDS_PER_DAY;
    let stored: Option<Usage> = env.storage().instance().get(&DataKey::Usage);
    let mut usage = stored.unwrap_or(Usage { day, sent_today: 0, exposure: 0 });
    if usage.day != day {
        usage.day = day;
        usage.sent_today = 0;
    }
    usage
}
