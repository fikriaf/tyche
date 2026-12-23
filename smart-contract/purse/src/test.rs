extern crate std;
use super::*;
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    auth::{ContractContext, ContractExecutable, CreateContractHostFnContext},
    testutils::{storage::Instance as _, Address as _, Ledger as _, MuxedAddress as _},
    token::StellarAssetClient,
    vec,
    xdr::{
        HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs,
        Limits as XdrLimits, ScAddress, ScSymbol, ScVal, SorobanAddressCredentials,
        SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
        SorobanCredentials, WriteXdr,
    },
    IntoVal, MuxedAddress,
};
use std::vec::Vec as StdVec;
use treasury::{Policy, Treasury, TreasuryClient, AUTH_CONTEXT};

const USDC: i128 = 10_000_000;
const LIMITS: Limits = Limits { per_payment: USDC, per_day: 5 * USDC };

struct Key(ExpandedSigningKey<MlDsa65>);

impl Key {
    fn new(seed: u8) -> Self {
        Key(ExpandedSigningKey::from_seed(&[seed; 32].into()))
    }
    fn hash(&self, env: &Env) -> BytesN<32> {
        let public = self.0.verifying_key().encode();
        BytesN::from_array(env, &Sha256::digest(public.as_slice()).into())
    }
    fn sign(&self, env: &Env, message: &[u8], context: &[u8]) -> Signature {
        let public = self.0.verifying_key().encode();
        let signature = self.0.sign_deterministic(message, context).unwrap().encode();
        Signature {
            public_key: BytesN::from_array(env, public.as_slice().try_into().unwrap()),
            signature: BytesN::from_array(env, signature.as_slice().try_into().unwrap()),
        }
    }
}

/// One call, with the calls below it that the same signature allows.
fn invocation(
    env: &Env,
    contract: &Address,
    function: &str,
    args: Vec<Val>,
    below: StdVec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    let args: StdVec<ScVal> = args.iter().map(|v| ScVal::try_from_val(env, &v).unwrap()).collect();
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: ScAddress::from(contract),
            function_name: ScSymbol(function.try_into().unwrap()),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: below.try_into().unwrap(),
    }
}

/// The account that issues USDC. It has no code: it only gives orders, and those count because it is the one
/// that calls.
#[contract]
struct Issuer;

struct World {
    env: Env,
    usdc: Address,
    issuer: Address,
    treasury: Address,
    purse: Address,
    owner: Key,
    agent: Key,
    shop: Address,
    nonce: std::cell::Cell<i64>,
}

impl World {
    /// A real treasury with 1,000 USDC, and its purse with 100 USDC and one approved shop.
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(20_000 * SECONDS_PER_DAY + 100);
        env.ledger().set_sequence_number(1_000);
        let issuer = env.register(Issuer, ());
        let usdc = env.register_stellar_asset_contract_v2(issuer.clone()).address();
        let (owner, agent) = (Key::new(1), Key::new(2));
        let policy = Policy {
            per_transfer: 100 * USDC,
            per_day: 250 * USDC,
            max_exposure: 400 * USDC,
            max_fee: USDC,
        };
        // Nothing here bridges, so the treasury's messenger is only an address.
        let messenger = Address::generate(&env);
        let treasury = env.register(
            Treasury,
            (owner.hash(&env), agent.hash(&env), usdc.clone(), messenger, policy),
        );
        let purse = env.register(Purse, (treasury.clone(), LIMITS));
        let mint = StellarAssetClient::new(&env, &usdc);
        env.as_contract(&issuer, || {
            mint.mint(&treasury, &(1_000 * USDC));
            mint.mint(&purse, &(100 * USDC));
        });
        let shop = Address::generate(&env);
        let nonce = std::cell::Cell::new(0);
        let world = World { env, usdc, issuer, treasury, purse, owner, agent, shop, nonce };
        world.set_payee(&world.shop, true).unwrap();
        world
    }

    fn client(&self) -> PurseClient<'static> {
        PurseClient::new(&self.env, &self.purse)
    }
    fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.env, &self.usdc).balance(of)
    }

    /// A real signature by `key` that lets `account` do `what`, with the nonce that comes next.
    fn entry(
        &self,
        key: &Key,
        account: &Address,
        context: &[u8],
        what: SorobanAuthorizedInvocation,
    ) -> SorobanAuthorizationEntry {
        self.nonce.set(self.nonce.get() + 1);
        self.entry_with(self.nonce.get(), key, account, account, context, what)
    }

    fn entry_with(
        &self,
        nonce: i64,
        key: &Key,
        account: &Address,
        signed_address: &Address,
        context: &[u8],
        what: SorobanAuthorizedInvocation,
    ) -> SorobanAuthorizationEntry {
        let env = &self.env;
        let expires = env.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: env.ledger().network_id().to_array().into(),
            nonce,
            signature_expiration_ledger: expires,
            invocation: what.clone(),
        });
        let mut message = Sha256::digest(preimage.to_xdr(XdrLimits::none()).unwrap()).to_vec();
        message.extend(signed_address.clone().to_xdr(env).iter());
        let signature: Val = key.sign(env, &message, context).into_val(env);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: ScAddress::from(account),
                nonce,
                signature_expiration_ledger: expires,
                signature: ScVal::try_from_val(env, &signature).unwrap(),
            }),
            root_invocation: what,
        }
    }

    // ---------- the agent ----------

    fn transfer_args(&self, to: &Address, amount: i128) -> Vec<Val> {
        (self.purse.clone(), to.clone(), amount).into_val(&self.env)
    }
    fn payment(&self, to: &Address, amount: i128) -> SorobanAuthorizedInvocation {
        invocation(&self.env, &self.usdc, "transfer", self.transfer_args(to, amount), StdVec::new())
    }
    /// What an x402 facilitator does: it submits the transfer that the agent signed.
    fn submit(&self, signed: SorobanAuthorizationEntry, to: &Address, amount: i128) -> bool {
        self.env.set_auths(&[signed]);
        TokenClient::new(&self.env, &self.usdc).try_transfer(&self.purse, to, &amount).is_ok()
    }
    fn pay_with(&self, key: &Key, to: &Address, amount: i128) -> bool {
        self.submit(self.entry(key, &self.purse, PAY_CONTEXT, self.payment(to, amount)), to, amount)
    }
    fn pay(&self, amount: i128) -> bool {
        self.pay_with(&self.agent, &self.shop, amount)
    }

    /// Why the purse refuses `contexts` that `key` signed. `None` is a host error, such as a wrong signature.
    fn check(&self, key: &Key, contexts: Vec<Context>) -> Result<(), Option<Error>> {
        let env = &self.env;
        let payload = BytesN::from_array(env, &[9; 32]);
        let mut message = payload.to_array().to_vec();
        message.extend(self.purse.clone().to_xdr(env).iter());
        let signature = key.sign(env, &message, PAY_CONTEXT).into_val(env);
        env.try_invoke_contract_check_auth::<Error>(&self.purse, &payload, signature, &contexts)
            .map_err(|e| e.ok())
    }
    fn call(&self, contract: &Address, function: &str, args: Vec<Val>) -> Context {
        let fn_name = Symbol::new(&self.env, function);
        Context::Contract(ContractContext { contract: contract.clone(), fn_name, args })
    }
    fn why(&self, to: &Address, amount: i128) -> Result<(), Option<Error>> {
        let context = self.call(&self.usdc, "transfer", self.transfer_args(to, amount));
        self.check(&self.agent, vec![&self.env, context])
    }

    // ---------- the owner, who signs as the treasury ----------

    fn order(&self, contract: &Address, function: &str, args: Vec<Val>) {
        let what = invocation(&self.env, contract, function, args, StdVec::new());
        self.env.set_auths(&[self.entry(&self.owner, &self.treasury, AUTH_CONTEXT, what)]);
    }
    fn set_payee(&self, payee: &Address, approved: bool) -> Result<(), Error> {
        self.order(&self.purse, "set_payee", (payee.clone(), approved).into_val(&self.env));
        self.client().try_set_payee(payee, &approved).map(|_| ()).map_err(|e| e.unwrap())
    }
    fn set_limits(&self, limits: Limits) -> Result<(), Error> {
        self.order(&self.purse, "set_limits", (limits.clone(),).into_val(&self.env));
        self.client().try_set_limits(&limits).map(|_| ()).map_err(|e| e.unwrap())
    }
    fn take_back(&self) -> Result<(), Error> {
        self.order(&self.purse, "take_back", vec![&self.env]);
        self.client().try_take_back().map(|_| ()).map_err(|e| e.unwrap())
    }
    fn freeze(&self, frozen: bool) {
        self.order(&self.treasury, "set_frozen", (frozen,).into_val(&self.env));
        TreasuryClient::new(&self.env, &self.treasury).set_frozen(&frozen);
    }
}

#[test]
fn the_agent_pays_an_approved_payee() {
    let w = World::new();
    assert!(w.pay(USDC / 100));
    assert_eq!(w.balance(&w.shop), USDC / 100);
    assert_eq!(w.balance(&w.purse), 100 * USDC - USDC / 100);
    assert_eq!(w.client().status().usage, Usage { day: 20_000, paid_today: USDC / 100 });
}

#[test]
fn a_payment_shows_only_the_transfer() {
    use soroban_sdk::testutils::Events as _;
    let w = World::new();
    assert!(w.pay(USDC));
    // x402's facilitator refuses a payment that publishes anything else.
    assert_eq!(w.env.events().all().events().len(), 1);
}

#[test]
fn limits_are_inclusive_and_enforced() {
    let w = World::new();
    assert_eq!(w.why(&w.shop, USDC + 1), Err(Some(Error::OverPaymentLimit)));
    assert!(!w.pay(USDC + 1));
    for _ in 0..5 {
        assert!(w.pay(USDC));
    }
    assert_eq!(w.why(&w.shop, 1), Err(Some(Error::OverDailyLimit)));
    assert!(!w.pay(1));
    assert_eq!(w.balance(&w.shop), 5 * USDC);
}

#[test]
fn a_new_day_starts_at_midnight_and_time_running_out_does_not_help() {
    let w = World::new();
    let midnight = 20_001 * SECONDS_PER_DAY;
    for _ in 0..5 {
        assert!(w.pay(USDC));
    }
    w.env.ledger().set_timestamp(midnight - 1);
    assert!(!w.pay(1));
    w.env.ledger().set_timestamp(midnight);
    assert_eq!(w.client().status().usage, Usage { day: 20_001, paid_today: 0 });
    assert!(w.pay(USDC));
    assert_eq!(w.client().status().usage, Usage { day: 20_001, paid_today: USDC });
}

#[test]
fn a_refused_or_failed_payment_does_not_count() {
    let w = World::new();
    w.set_limits(Limits { per_payment: 1_000 * USDC, per_day: 1_000 * USDC }).unwrap();
    // The purse allows this one, but it does not have the money.
    assert_eq!(w.why(&w.shop, 101 * USDC), Ok(()));
    let before = w.client().status().usage;
    assert!(!w.pay(101 * USDC));
    assert_eq!(w.client().status().usage, before);
}

#[test]
fn zero_negative_and_huge_amounts_fail() {
    let w = World::new();
    for amount in [0, -1, i128::MIN] {
        assert_eq!(w.why(&w.shop, amount), Err(Some(Error::InvalidAmount)), "{amount}");
        assert!(!w.pay(amount));
    }
    w.set_limits(Limits { per_payment: i128::MAX, per_day: i128::MAX }).unwrap();
    assert!(w.pay(USDC));
    // The sum would overflow, which must not turn into a small number.
    assert_eq!(w.why(&w.shop, i128::MAX), Err(None));
    assert!(!w.pay(i128::MAX));
    assert_eq!(w.balance(&w.shop), USDC);
}

#[test]
fn only_approved_payees_are_paid() {
    let w = World::new();
    let thief = Address::generate(&w.env);
    assert_eq!(w.why(&thief, 1), Err(Some(Error::PayeeNotApproved)));
    assert!(!w.pay_with(&w.agent, &thief, 1));
    w.set_payee(&w.shop, false).unwrap();
    assert!(!w.pay(1));
    assert_eq!(w.client().status().payees, vec![&w.env]);
}

#[test]
fn the_purse_and_the_usdc_contract_cannot_be_payees() {
    let w = World::new();
    for payee in [&w.purse, &w.usdc] {
        assert_eq!(w.set_payee(payee, true), Err(Error::InvalidPayee));
        assert!(!w.pay_with(&w.agent, payee, 1));
    }
}

#[test]
fn the_list_of_payees_has_no_doubles_and_an_end() {
    let w = World::new();
    w.set_payee(&w.shop, true).unwrap();
    assert_eq!(w.client().status().payees, vec![&w.env, w.shop.clone()]);
    for _ in 1..MAX_PAYEES {
        w.set_payee(&Address::generate(&w.env), true).unwrap();
    }
    let one_more = Address::generate(&w.env);
    assert_eq!(w.set_payee(&one_more, true), Err(Error::TooManyPayees));
    w.set_payee(&w.shop, false).unwrap();
    w.set_payee(&one_more, true).unwrap();
    // Removing one that is not there changes nothing.
    w.set_payee(&w.shop, false).unwrap();
    assert_eq!(w.client().status().payees.len(), MAX_PAYEES);
}

#[test]
fn nothing_but_one_plain_transfer_is_signed_for() {
    let w = World::new();
    let env = &w.env;
    let refused = |contexts: Vec<Context>| {
        assert_eq!(w.check(&w.agent, contexts), Err(Some(Error::NotAPayment)));
    };
    let args = || w.transfer_args(&w.shop, USDC);
    let good = || w.call(&w.usdc, "transfer", args());
    assert_eq!(w.check(&w.agent, vec![env, good()]), Ok(()));

    refused(vec![env]);
    refused(vec![env, good(), good()]);
    // Another token, and this contract's or the treasury's own functions.
    let other = env.register_stellar_asset_contract_v2(Address::generate(env)).address();
    refused(vec![env, w.call(&other, "transfer", args())]);
    refused(vec![env, w.call(&w.purse, "take_back", vec![env])]);
    refused(vec![env, w.call(&w.treasury, "withdraw_all", (w.shop.clone(),).into_val(env))]);
    // Other functions of USDC, also with a transfer's arguments.
    for function in ["approve", "burn", "transfer_from", "set_admin", "mint"] {
        refused(vec![env, w.call(&w.usdc, function, args())]);
    }
    // Someone else's money, a number missing, one too many, and an address with a memo in it.
    let from_other: Vec<Val> = (w.treasury.clone(), w.shop.clone(), USDC).into_val(env);
    refused(vec![env, w.call(&w.usdc, "transfer", from_other)]);
    let mut short = args();
    short.pop_back();
    refused(vec![env, w.call(&w.usdc, "transfer", short)]);
    let mut long = args();
    long.push_back(1u32.into_val(env));
    refused(vec![env, w.call(&w.usdc, "transfer", long)]);
    let muxed = MuxedAddress::generate(env);
    let to_muxed: Vec<Val> = (w.purse.clone(), muxed, USDC).into_val(env);
    refused(vec![env, w.call(&w.usdc, "transfer", to_muxed)]);
    // A new contract in the purse's name.
    refused(vec![
        env,
        Context::CreateContractHostFn(CreateContractHostFnContext {
            executable: ContractExecutable::Wasm(BytesN::from_array(env, &[1; 32])),
            salt: BytesN::from_array(env, &[1; 32]),
        }),
    ]);
}

#[test]
fn a_payment_cannot_carry_another_order_below_it() {
    let w = World::new();
    let approve: Vec<Val> =
        (w.purse.clone(), w.shop.clone(), 100 * USDC, 1_050u32).into_val(&w.env);
    let below = invocation(&w.env, &w.usdc, "approve", approve, StdVec::new());
    let args = w.transfer_args(&w.shop, 1);
    let both = invocation(&w.env, &w.usdc, "transfer", args, std::vec![below]);
    assert!(!w.submit(w.entry(&w.agent, &w.purse, PAY_CONTEXT, both), &w.shop, 1));
    assert_eq!(w.balance(&w.shop), 0);
}

#[test]
fn an_allowance_never_comes_from_the_agent() {
    let w = World::new();
    let args: Vec<Val> = (w.purse.clone(), w.shop.clone(), USDC, 1_050u32).into_val(&w.env);
    let what = invocation(&w.env, &w.usdc, "approve", args, StdVec::new());
    w.env.set_auths(&[w.entry(&w.agent, &w.purse, PAY_CONTEXT, what)]);
    let token = TokenClient::new(&w.env, &w.usdc);
    assert!(token.try_approve(&w.purse, &w.shop, &USDC, &1_050).is_err());
    let args: Vec<Val> = (w.purse.clone(), USDC).into_val(&w.env);
    let what = invocation(&w.env, &w.usdc, "burn", args, StdVec::new());
    w.env.set_auths(&[w.entry(&w.agent, &w.purse, PAY_CONTEXT, what)]);
    assert!(token.try_burn(&w.purse, &USDC).is_err());
}

#[test]
fn only_the_agents_key_pays_and_only_with_its_own_kind_of_signature() {
    let w = World::new();
    let context = || vec![&w.env, w.call(&w.usdc, "transfer", w.transfer_args(&w.shop, 1))];
    for key in [&w.owner, &Key::new(3)] {
        assert_eq!(w.check(key, context()), Err(Some(Error::UnknownSigner)));
        assert!(!w.pay_with(key, &w.shop, 1));
    }
    let what = || w.payment(&w.shop, 1);
    // Made for the treasury's own kinds of orders.
    for wrong in [AUTH_CONTEXT, treasury::TRANSFER_CONTEXT, treasury::FREEZE_CONTEXT, b""] {
        assert!(!w.submit(w.entry(&w.agent, &w.purse, wrong, what()), &w.shop, 1));
    }
    // Made for another purse of the same agent.
    let other = w.env.register(Purse, (w.treasury.clone(), LIMITS));
    let signed = w.entry_with(77, &w.agent, &w.purse, &other, PAY_CONTEXT, what());
    assert!(!w.submit(signed, &w.shop, 1));
    // The agent's public key with a signature by someone else.
    let mut forged = w.entry(&Key::new(3), &w.purse, PAY_CONTEXT, what());
    let real = w.entry(&w.agent, &w.purse, PAY_CONTEXT, what());
    let (SorobanCredentials::Address(forged_by), SorobanCredentials::Address(real_by)) =
        (&mut forged.credentials, &real.credentials)
    else {
        panic!()
    };
    let (ScVal::Map(Some(map)), ScVal::Map(Some(real_map))) =
        (&mut forged_by.signature, &real_by.signature)
    else {
        panic!()
    };
    let mut fields = map.0.to_vec();
    fields[0] = real_map.0[0].clone();
    map.0 = fields.try_into().unwrap();
    assert!(!w.submit(forged, &w.shop, 1));
    assert!(w.submit(real, &w.shop, 1));
}

#[test]
fn a_payment_signature_works_once_in_time_and_only_for_what_it_says() {
    let w = World::new();
    let thief = Address::generate(&w.env);
    w.set_payee(&thief, true).unwrap();
    let signed = w.entry(&w.agent, &w.purse, PAY_CONTEXT, w.payment(&w.shop, 5));
    assert!(!w.submit(signed.clone(), &w.shop, 6));
    assert!(!w.submit(signed.clone(), &thief, 5));
    assert!(w.submit(signed.clone(), &w.shop, 5));
    assert!(!w.submit(signed, &w.shop, 5));
    let late = w.entry(&w.agent, &w.purse, PAY_CONTEXT, w.payment(&w.shop, 5));
    w.env.ledger().set_sequence_number(1_101);
    assert!(!w.submit(late, &w.shop, 5));
    assert_eq!(w.balance(&w.shop), 5);
}

#[test]
fn the_agent_cannot_cancel_what_the_owner_signed() {
    let w = World::new();
    let take_back = invocation(&w.env, &w.purse, "take_back", vec![&w.env], StdVec::new());
    let owners = w.entry_with(500, &w.owner, &w.treasury, &w.treasury, AUTH_CONTEXT, take_back);
    // The agent sees the owner's order on its way and uses the same nonce first, in a payment that is allowed.
    let paid = w.entry_with(500, &w.agent, &w.purse, &w.purse, PAY_CONTEXT, w.payment(&w.shop, 1));
    assert!(w.submit(paid, &w.shop, 1));
    // The owner's order is for the treasury's account, where the agent can't use up anything.
    let args = w.transfer_args(&w.shop, 1);
    let what = invocation(&w.env, &w.usdc, "transfer", args, StdVec::new());
    for context in [PAY_CONTEXT, AUTH_CONTEXT] {
        let as_treasury =
            w.entry_with(500, &w.agent, &w.treasury, &w.treasury, context, what.clone());
        w.env.set_auths(&[as_treasury]);
        let token = TokenClient::new(&w.env, &w.usdc);
        assert!(token.try_transfer(&w.treasury, &w.shop, &1).is_err());
    }
    w.env.set_auths(&[owners]);
    w.client().take_back();
    assert_eq!(w.balance(&w.purse), 0);
    assert_eq!(w.balance(&w.treasury), 1_100 * USDC - 1);
}

#[test]
fn a_payment_does_not_outgrow_an_order_the_owner_prepared() {
    let w = World::new();
    let size = || {
        w.env.as_contract(&w.purse, || {
            let usage: Usage = w.env.storage().instance().get(&DataKey::Usage).unwrap();
            usage.to_xdr(&w.env).len()
        })
    };
    let before = size();
    assert!(w.pay(USDC));
    assert_eq!(size(), before);
}

#[test]
fn a_freeze_of_the_treasury_stops_the_purse_too() {
    let w = World::new();
    w.freeze(true);
    assert_eq!(w.why(&w.shop, 1), Err(Some(Error::Frozen)));
    assert!(!w.pay(1));
    // The owner still gets the money out.
    w.take_back().unwrap();
    assert_eq!(w.balance(&w.purse), 0);
    w.freeze(false);
    w.env.as_contract(&w.issuer, || StellarAssetClient::new(&w.env, &w.usdc).mint(&w.purse, &USDC));
    assert!(w.pay(1));
}

#[test]
fn a_new_agent_key_retires_the_old_one_here_too() {
    let w = World::new();
    let new = Key::new(4);
    w.order(&w.treasury, "set_agent", (new.hash(&w.env),).into_val(&w.env));
    TreasuryClient::new(&w.env, &w.treasury).set_agent(&new.hash(&w.env));
    assert!(!w.pay(1));
    assert!(w.pay_with(&new, &w.shop, 1));
}

#[test]
fn only_the_owner_gives_orders() {
    let w = World::new();
    let c = w.client();
    let thief = Address::generate(&w.env);
    let more = Limits { per_payment: 100 * USDC, per_day: 100 * USDC };
    let limits: Vec<Val> = (more.clone(),).into_val(&w.env);
    let payee: Vec<Val> = (thief.clone(), true).into_val(&w.env);
    let before = c.status();
    let refused = |auths: &dyn Fn(&str, Vec<Val>) -> StdVec<SorobanAuthorizationEntry>| {
        w.env.set_auths(&auths("set_limits", limits.clone()));
        assert!(c.try_set_limits(&more).is_err());
        w.env.set_auths(&auths("set_payee", payee.clone()));
        assert!(c.try_set_payee(&thief, &true).is_err());
        w.env.set_auths(&auths("take_back", vec![&w.env]));
        assert!(c.try_take_back().is_err());
    };
    refused(&|_, _| StdVec::new());
    let what = |f: &str, args| invocation(&w.env, &w.purse, f, args, StdVec::new());
    // The agent, as the treasury and as the purse. The owner's signature for the wrong account.
    refused(&|f, a| std::vec![w.entry(&w.agent, &w.treasury, AUTH_CONTEXT, what(f, a))]);
    refused(&|f, a| std::vec![w.entry(&w.agent, &w.purse, PAY_CONTEXT, what(f, a))]);
    refused(&|f, a| std::vec![w.entry(&w.owner, &w.purse, AUTH_CONTEXT, what(f, a))]);
    assert_eq!(c.status(), before);
    assert_eq!(w.balance(&w.purse), 100 * USDC);
}

#[test]
fn the_owner_changes_the_limits() {
    let w = World::new();
    assert!(w.pay(USDC));
    w.set_limits(Limits { per_payment: 2 * USDC, per_day: 2 * USDC }).unwrap();
    // What was paid today still counts.
    assert_eq!(w.why(&w.shop, USDC + 1), Err(Some(Error::OverDailyLimit)));
    assert!(w.pay(USDC));
    w.set_limits(Limits { per_payment: 0, per_day: 0 }).unwrap();
    assert!(!w.pay(1));
    for bad in [Limits { per_payment: -1, per_day: 1 }, Limits { per_payment: 1, per_day: -1 }] {
        assert_eq!(w.set_limits(bad), Err(Error::InvalidLimits));
    }
}

#[test]
fn taking_back_needs_something_to_take() {
    let w = World::new();
    w.take_back().unwrap();
    assert_eq!(w.balance(&w.treasury), 1_100 * USDC);
    assert_eq!(w.take_back(), Err(Error::InvalidAmount));
}

#[test]
fn the_owners_orders_keep_the_purse_alive_and_payments_cost_no_rent() {
    let w = World::new();
    let ttl = || w.env.as_contract(&w.purse, || w.env.storage().instance().get_ttl());
    w.env.ledger().set_sequence_number(1_000 + TTL_EXTEND_TO - TTL_THRESHOLD + 1);
    let left = ttl();
    assert!(left < TTL_THRESHOLD);
    // Rent in a payment would lift its fee over what x402's facilitators accept.
    assert!(w.pay(1));
    assert_eq!(ttl(), left);
    w.set_limits(LIMITS).unwrap();
    assert_eq!(ttl(), TTL_EXTEND_TO);
}
