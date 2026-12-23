//! A USDC treasury that is its own account and accepts only ML-DSA-65
//! (post-quantum) signatures.
//!
//! * The **owner** key signs for the account and can do anything it can do.
//! * The **agent** key never signs for the account. It can only sign a
//!   [`Transfer`] for [`Treasury::bridge`], which sends USDC to approved
//!   addresses on other chains within limits this contract enforces, and stop
//!   those transfers with [`Treasury::freeze`].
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
pub const TRANSFER_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/transfer";
pub const FREEZE_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/freeze";
pub const OWNER_PROOF_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/new-owner";

/// Circle's version 0 forwarding hook: Circle submits the mint on the other chain.
const FORWARD_HOOK: &[u8; 32] = b"cctp-forward\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0";
const STANDARD_FINALITY: u32 = 2000;
/// CCTP moves 6 decimals and Stellar USDC has 7, so the last digit must be zero.
const CCTP_UNIT: i128 = 10;

/// The agent's signatures work for at most about an hour before they expire.
const MAX_VALID_LEDGERS: u32 = 720;

const SECONDS_PER_DAY: u64 = 86_400;
const LEDGERS_PER_DAY: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * LEDGERS_PER_DAY;
const TTL_EXTEND_TO: u32 = 90 * LEDGERS_PER_DAY;

/// Numbered from 101 because USDC numbers its own errors from 1, and those come
/// through `bridge` too.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    UnknownSigner = 101,
    /// Already used, out of order, past `valid_until`, or valid for too long.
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
    /// The owner gave the messenger an allowance by hand, and it is not used up.
    AllowanceInUse = 112,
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
    /// Highest bridge fee the agent may accept per transfer. A tenth of the
    /// amount is the most in any case.
    pub max_fee: i128,
}

/// What the agent signs, together with this treasury's address.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transfer {
    pub amount: i128,
    pub domain: u32,
    pub recipient: BytesN<32>,
    pub max_fee: i128,
    pub reason: Symbol,
    /// Must equal [`Usage::transfers`], so each signature works once and only
    /// one of several retries can land.
    pub sequence: u64,
    /// Last ledger this may land in, at most `MAX_VALID_LEDGERS` from now.
    pub valid_until: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Usage {
    pub day: u64,
    pub sent_today: i128,
    pub exposure: i128,
    /// Lifetime total the owner has recorded as returned, spent or paid in fees.
    pub returned: i128,
    /// Bridge transfers made so far.
    pub transfers: u64,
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
    pub sequence: u64,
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
        // Stored now so the first transfer does not make the state bigger than
        // a transaction the owner prepared before it allows for.
        let day = env.ledger().timestamp() / SECONDS_PER_DAY;
        let usage = Usage { day, sent_today: 0, exposure: 0, returned: 0, transfers: 0 };
        store.set(&DataKey::Usage, &usage);
        OwnerSet { owner }.publish(&env);
        AgentSet { agent }.publish(&env);
        PolicySet { policy }.publish(&env);
        Ok(())
    }

    /// Burn USDC here so Circle mints it for `recipient` on another chain.
    /// Needs the agent's signature over [`Transfer`]. It is checked here and not
    /// with `require_auth`, because the network keeps one list of used nonces per
    /// account: an agent that signs for the account could cancel the owner's
    /// pending transactions by using their nonces first.
    pub fn bridge(env: Env, transfer: Transfer, signature: Signature) -> Result<(), Error> {
        if key_hash(&env, &signature.public_key) != get::<BytesN<32>>(&env, &DataKey::Agent) {
            return Err(Error::UnknownSigner);
        }
        let me = env.current_contract_address();
        let message = (me.clone(), transfer.clone()).to_xdr(&env);
        verify(&env, &signature, &message, TRANSFER_CONTEXT);
        extend_instance(&env);

        let store = env.storage().instance();
        let policy: Policy = get(&env, &DataKey::Policy);
        let mut usage = usage_now(&env);
        let Transfer { amount, domain, recipient, max_fee, reason, sequence, valid_until } =
            transfer;

        let now = env.ledger().sequence();
        if sequence != usage.transfers || now > valid_until || valid_until - now > MAX_VALID_LEDGERS
        {
            return Err(Error::StaleTransfer);
        }
        if get::<bool>(&env, &DataKey::Frozen) {
            return Err(Error::Frozen);
        }
        if amount <= 0 || amount % CCTP_UNIT != 0 || max_fee % CCTP_UNIT != 0 {
            return Err(Error::InvalidAmount);
        }
        // At most a tenth, or a stolen agent key could burn the money as fees.
        if max_fee < 0 || max_fee > policy.max_fee || max_fee > amount / 10 {
            return Err(Error::FeeTooHigh);
        }
        if !Self::is_approved(env.clone(), domain, recipient.clone()) {
            return Err(Error::DestinationNotApproved);
        }
        extend_destination(&env, &DataKey::Destination(domain, recipient.clone()));
        if amount > policy.per_transfer {
            return Err(Error::OverTransferLimit);
        }
        usage.sent_today += amount;
        usage.exposure += amount;
        usage.transfers += 1;
        if usage.sent_today > policy.per_day {
            return Err(Error::OverDailyLimit);
        }
        if usage.exposure > policy.max_exposure {
            return Err(Error::OverExposureLimit);
        }
        let usdc: Address = get(&env, &DataKey::Usdc);
        let messenger: Address = get(&env, &DataKey::Messenger);
        let token = TokenClient::new(&env, &usdc);
        // There is only one allowance per spender, so ours would replace the owner's.
        if token.allowance(&me, &messenger) != 0 {
            return Err(Error::AllowanceInUse);
        }
        store.set(&DataKey::Usage, &usage);
        // The allowance dies with this ledger, so nothing is left to abuse.
        token.approve(&me, &messenger, &amount, &now);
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

        Bridged { domain, recipient, amount, max_fee, reason, sequence }.publish(&env);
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
            extend_destination(&env, &key);
        } else {
            env.storage().persistent().remove(&key);
        }
        DestinationSet { domain, recipient, approved }.publish(&env);
    }

    /// Owner only. Stops `bridge`; the owner can still withdraw. If the agent's
    /// key was stolen, change it before unfreezing: whoever had it can have
    /// signed transfers for any later time.
    pub fn set_frozen(env: Env, frozen: bool) {
        authorize(&env);
        env.storage().instance().set(&DataKey::Frozen, &frozen);
        FrozenSet { frozen }.publish(&env);
    }

    /// Owner only. Sends `to` all the USDC that is here when this lands. A plain
    /// `transfer` of the whole balance fails when the agent moves a little first.
    /// Signing it again also sends what has come in since.
    pub fn withdraw_all(env: Env, to: Address) -> Result<(), Error> {
        authorize(&env);
        let me = env.current_contract_address();
        let usdc = TokenClient::new(&env, &get(&env, &DataKey::Usdc));
        let all = usdc.balance(&me);
        if all <= 0 {
            return Err(Error::InvalidAmount);
        }
        usdc.transfer(&me, &to, &all);
        Ok(())
    }

    /// The agent's emergency stop, for when someone else uses its key and the
    /// owner's key is offline. Whoever stole the key can call it too, but only to
    /// stop `bridge`: unfreezing, withdrawing and changing the key stay with the
    /// owner. Checked here and not with `require_auth` for the same reason as in
    /// [`Treasury::bridge`].
    ///
    /// Until `valid_until`, anyone can send the signature again after an
    /// unfreeze. Changing the agent's key first ends that.
    pub fn freeze(env: Env, valid_until: u32, signature: Signature) -> Result<(), Error> {
        if key_hash(&env, &signature.public_key) != get::<BytesN<32>>(&env, &DataKey::Agent) {
            return Err(Error::UnknownSigner);
        }
        let message = (env.current_contract_address(), valid_until).to_xdr(&env);
        verify(&env, &signature, &message, FREEZE_CONTEXT);
        extend_instance(&env);

        let now = env.ledger().sequence();
        if now > valid_until || valid_until - now > MAX_VALID_LEDGERS {
            return Err(Error::StaleTransfer);
        }
        if get::<bool>(&env, &DataKey::Frozen) {
            return Err(Error::Frozen);
        }
        env.storage().instance().set(&DataKey::Frozen, &true);
        FrozenSet { frozen: true }.publish(&env);
        Ok(())
    }

    /// Owner only. Free up exposure after money came back, was spent or went to
    /// bridge fees. The contract cannot see other chains, so it relies on the
    /// owner here. A total that is too high cannot be lowered: reduce
    /// `max_exposure` by the difference instead.
    ///
    /// `total` is the lifetime total, not the new amount, so signing the same
    /// return twice counts it once. Take it from your own books: adding to
    /// `Usage::returned` on a retry counts the first try again.
    pub fn record_return(env: Env, total: i128) -> Result<(), Error> {
        authorize(&env);
        let mut usage = usage_now(&env);
        if total <= usage.returned || total - usage.returned > usage.exposure {
            return Err(Error::InvalidAmount);
        }
        let amount = total - usage.returned;
        usage.exposure -= amount;
        usage.returned = total;
        env.storage().instance().set(&DataKey::Usage, &usage);
        ReturnRecorded { amount, exposure: usage.exposure }.publish(&env);
        Ok(())
    }

    /// Owner only.
    pub fn set_agent(env: Env, agent: BytesN<32>) -> Result<(), Error> {
        authorize(&env);
        // No proof as in `set_owner`: a wrong key only stops the agent, and the owner can set another.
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
        let owner = key_hash(&env, &public_key);
        let proof = Signature { public_key, signature: proof };
        let message = env.current_contract_address().to_xdr(&env);
        verify(&env, &proof, &message, OWNER_PROOF_CONTEXT);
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

    /// Owner only: see [`Treasury::bridge`] for the agent.
    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Signature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        if key_hash(&env, &signature.public_key) != get::<BytesN<32>>(&env, &DataKey::Owner) {
            return Err(Error::UnknownSigner);
        }
        // The older credential format leaves the account address out of the
        // payload. Signing it too stops reuse on another treasury with this key.
        let mut message: Bytes = signature_payload.into();
        message.append(&env.current_contract_address().to_xdr(&env));
        verify(&env, &signature, &message, AUTH_CONTEXT);
        Ok(())
    }
}

/// Requires the owner's signature: runs `__check_auth` above.
fn authorize(env: &Env) {
    env.current_contract_address().require_auth();
    extend_instance(env);
}

/// Traps when the signature is invalid.
fn verify(env: &Env, by: &Signature, message: &Bytes, context: &[u8]) {
    let context = Bytes::from_slice(env, context);
    env.crypto().ml_dsa_65_verify(&by.public_key, message, &by.signature, &context);
}

fn extend_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn extend_destination(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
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
    let mut usage: Usage = get(env, &DataKey::Usage);
    if usage.day != day {
        usage.day = day;
        usage.sent_today = 0;
    }
    usage
}
