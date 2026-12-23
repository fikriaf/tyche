//! A small account from which the treasury's agent pays for things on the web
//! with x402, whose payments are USDC transfers that the payer's account signs.
//! The treasury can't do that itself: it lets only its owner sign for it.
//!
//! * The **agent** key signs for this account, and only for one USDC transfer
//!   to a payee the owner approved, within the owner's limits.
//! * The **owner** never signs for this account. Orders need the treasury's
//!   authorization and so the owner's key. The network keeps one list of used
//!   nonces per account, so the agent can't cancel an order by using its nonce.
//!
//! The treasury also says which key is the agent's and whether it is frozen, so
//! a new agent key or a freeze there works here at once.
#![no_std]
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    token::TokenClient,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Map, Symbol, TryFromVal, Val, Vec,
};

#[cfg(test)]
mod test;

/// FIPS 204 context string. The treasury has others, so no signature works for both.
pub const PAY_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/purse";

/// Every payment reads the whole list.
const MAX_PAYEES: u32 = 20;

const SECONDS_PER_DAY: u64 = 86_400;
const LEDGERS_PER_DAY: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * LEDGERS_PER_DAY;
const TTL_EXTEND_TO: u32 = 90 * LEDGERS_PER_DAY;

/// Numbered from 101 because USDC numbers its own errors from 1.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    UnknownSigner = 101,
    /// The treasury is frozen.
    Frozen = 102,
    /// The agent signed something else than one plain USDC transfer.
    NotAPayment = 103,
    InvalidAmount = 104,
    PayeeNotApproved = 105,
    OverPaymentLimit = 106,
    OverDailyLimit = 107,
    InvalidLimits = 108,
    InvalidPayee = 109,
    TooManyPayees = 110,
}

/// In USDC units (7 decimals).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Limits {
    pub per_payment: i128,
    /// Per UTC day, so up to twice this can move around midnight.
    pub per_day: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Usage {
    pub day: u64,
    pub paid_today: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    pub treasury: Address,
    pub usdc: Address,
    pub limits: Limits,
    pub usage: Usage,
    pub payees: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    pub public_key: BytesN<1952>,
    pub signature: BytesN<3309>,
}

#[contracttype]
enum DataKey {
    Treasury,
    Usdc,
    Limits,
    Usage,
    Payees,
}

#[contractevent]
pub struct LimitsSet {
    pub limits: Limits,
}

#[contractevent]
pub struct PayeeSet {
    #[topic]
    pub payee: Address,
    pub approved: bool,
}

/// The one function used from the treasury. A map, to read single fields of it.
#[contractclient(name = "TreasuryClient")]
pub trait Treasury {
    fn status(env: Env) -> Map<Symbol, Val>;
}

#[contract]
pub struct Purse;

#[contractimpl]
impl Purse {
    pub fn __constructor(env: Env, treasury: Address, limits: Limits) -> Result<(), Error> {
        check_limits(&limits)?;
        let usdc: Address = field(&env, &TreasuryClient::new(&env, &treasury).status(), "usdc");
        let store = env.storage().instance();
        store.set(&DataKey::Treasury, &treasury);
        store.set(&DataKey::Usdc, &usdc);
        store.set(&DataKey::Limits, &limits);
        store.set(&DataKey::Payees, &Vec::<Address>::new(&env));
        // Stored now so that the first payment does not make the state bigger
        // than an order the owner prepared before it allows for.
        let day = env.ledger().timestamp() / SECONDS_PER_DAY;
        store.set(&DataKey::Usage, &Usage { day, paid_today: 0 });
        LimitsSet { limits }.publish(&env);
        Ok(())
    }

    /// Owner only.
    pub fn set_limits(env: Env, limits: Limits) -> Result<(), Error> {
        authorize(&env);
        check_limits(&limits)?;
        env.storage().instance().set(&DataKey::Limits, &limits);
        LimitsSet { limits }.publish(&env);
        Ok(())
    }

    /// Owner only. Approve or remove an address that the agent may pay.
    pub fn set_payee(env: Env, payee: Address, approved: bool) -> Result<(), Error> {
        authorize(&env);
        let mut payees: Vec<Address> = get(&env, &DataKey::Payees);
        let at = payees.first_index_of(&payee);
        if approved && at.is_none() {
            // Money sent to the USDC contract is lost.
            if payee == env.current_contract_address() || payee == get(&env, &DataKey::Usdc) {
                return Err(Error::InvalidPayee);
            }
            if payees.len() >= MAX_PAYEES {
                return Err(Error::TooManyPayees);
            }
            payees.push_back(payee.clone());
        }
        if let (false, Some(at)) = (approved, at) {
            payees.remove(at);
        }
        env.storage().instance().set(&DataKey::Payees, &payees);
        PayeeSet { payee, approved }.publish(&env);
        Ok(())
    }

    /// Owner only. Sends all the USDC that is here when this lands back to the
    /// treasury. Works while the treasury is frozen.
    pub fn take_back(env: Env) -> Result<(), Error> {
        let treasury = authorize(&env);
        let me = env.current_contract_address();
        let usdc = TokenClient::new(&env, &get(&env, &DataKey::Usdc));
        let all = usdc.balance(&me);
        if all <= 0 {
            return Err(Error::InvalidAmount);
        }
        usdc.transfer(&me, &treasury, &all);
        Ok(())
    }

    pub fn status(env: Env) -> Status {
        Status {
            treasury: get(&env, &DataKey::Treasury),
            usdc: get(&env, &DataKey::Usdc),
            limits: get(&env, &DataKey::Limits),
            usage: usage_now(&env),
            payees: get(&env, &DataKey::Payees),
        }
    }
}

#[contractimpl]
impl CustomAccountInterface for Purse {
    type Signature = Signature;
    type Error = Error;

    /// The agent only, for one payment. Publishes nothing, because x402's
    /// facilitator refuses a payment with any event besides the transfer, and
    /// extends no TTL, because rent could lift the fee over what it accepts.
    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let treasury: Address = get(&env, &DataKey::Treasury);
        let status = TreasuryClient::new(&env, &treasury).status();
        let hash: BytesN<32> = env.crypto().sha256(signature.public_key.as_ref()).into();
        if hash != field::<BytesN<32>>(&env, &status, "agent") {
            return Err(Error::UnknownSigner);
        }
        // The older credential format leaves the account address out of the
        // payload. Signing it too stops reuse on another purse with this key.
        let me = env.current_contract_address();
        let mut message: Bytes = signature_payload.into();
        message.append(&me.clone().to_xdr(&env));
        let context = Bytes::from_slice(&env, PAY_CONTEXT);
        // Traps when the signature is invalid.
        let Signature { public_key, signature } = signature;
        env.crypto().ml_dsa_65_verify(&public_key, &message, &signature, &context);
        if field(&env, &status, "frozen") {
            return Err(Error::Frozen);
        }

        // One signature may cover a whole tree of calls. All of them are in this list.
        let (1, Some(Context::Contract(call))) = (auth_contexts.len(), auth_contexts.get(0)) else {
            return Err(Error::NotAPayment);
        };
        if call.contract != get(&env, &DataKey::Usdc)
            || call.fn_name != Symbol::new(&env, "transfer")
            || call.args.len() != 3
        {
            return Err(Error::NotAPayment);
        }
        let Ok((from, to, amount)) =
            <(Address, Address, i128)>::try_from_val(&env, call.args.as_val())
        else {
            return Err(Error::NotAPayment);
        };
        if from != me {
            return Err(Error::NotAPayment);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if !get::<Vec<Address>>(&env, &DataKey::Payees).contains(&to) {
            return Err(Error::PayeeNotApproved);
        }
        let limits: Limits = get(&env, &DataKey::Limits);
        if amount > limits.per_payment {
            return Err(Error::OverPaymentLimit);
        }
        let mut usage = usage_now(&env);
        usage.paid_today += amount;
        if usage.paid_today > limits.per_day {
            return Err(Error::OverDailyLimit);
        }
        env.storage().instance().set(&DataKey::Usage, &usage);
        Ok(())
    }
}

/// Requires the owner's signature, which the treasury checks. Returns the treasury.
fn authorize(env: &Env) -> Address {
    let treasury: Address = get(env, &DataKey::Treasury);
    treasury.require_auth();
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    treasury
}

fn get<T: TryFromVal<Env, Val>>(env: &Env, key: &DataKey) -> T {
    env.storage().instance().get(key).unwrap()
}

fn field<T: TryFromVal<Env, Val>>(env: &Env, status: &Map<Symbol, Val>, name: &str) -> T {
    let value = status.get(Symbol::new(env, name)).unwrap();
    T::try_from_val(env, &value).ok().unwrap()
}

fn check_limits(limits: &Limits) -> Result<(), Error> {
    if limits.per_payment < 0 || limits.per_day < 0 {
        return Err(Error::InvalidLimits);
    }
    Ok(())
}

fn usage_now(env: &Env) -> Usage {
    let day = env.ledger().timestamp() / SECONDS_PER_DAY;
    let mut usage: Usage = get(env, &DataKey::Usage);
    if usage.day != day {
        usage = Usage { day, paid_today: 0 };
    }
    usage
}
