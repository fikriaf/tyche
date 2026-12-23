extern crate std;
use super::*;
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Events as _, IssuerFlags, Ledger as _,
    },
    token::StellarAssetClient,
    vec,
    xdr::{
        HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits, ScAddress,
        ScSymbol, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    },
    Event as _, IntoVal, TryFromVal, Val,
};
use std::vec::Vec as StdVec;

#[path = "../../verify/conformance.rs"]
mod conformance;

/// The code Circle runs on testnet, and what it takes to set it up.
mod circle {
    use super::*;
    pub const TRANSMITTER: &[u8] = include_bytes!("../../circle/message_transmitter.wasm");
    pub const MESSENGER: &[u8] = include_bytes!("../../circle/token_messenger_minter.wasm");

    #[contracttype]
    pub struct TransmitterParams {
        pub admin: Address,
        pub attester_manager: Address,
        pub attesters: Vec<BytesN<20>>,
        pub local_domain: u32,
        pub max_message_body_size: u32,
        pub owner: Address,
        pub pauser: Address,
        pub rescuer: Address,
        pub signature_threshold: u32,
        pub version: u32,
    }

    #[contracttype]
    pub struct MessengerParams {
        pub admin: Address,
        pub denylister: Address,
        pub fee_recipient: Address,
        pub message_body_version: u32,
        pub message_transmitter: Address,
        pub min_fee_controller: Address,
        pub owner: Address,
        pub pauser: Address,
        pub remote_domains: Vec<u32>,
        pub remote_token_messengers: Vec<BytesN<32>>,
        pub rescuer: Address,
        pub token_controller: Address,
    }

    #[allow(dead_code)]
    #[contractclient(name = "SetupClient")]
    pub trait Setup {
        fn set_token_decimal_config(local_token: Address, local_decimals: u32, canonical: u32);
        fn set_max_burn_amount_per_message(local_token: Address, limit: i128);
        fn set_min_fee(burn_token: Address, min_fee: i128);
        fn pause();
        fn unpause();
        fn denylist(account: Address);
        fn un_denylist(account: Address);
        fn remove_remote_token_messenger(domain: u32);
        fn add_remote_token_messenger(domain: u32, token_messenger: BytesN<32>);
    }
}

const USDC: i128 = 10_000_000;
const FEE: i128 = 200_000;
const BASE: u32 = 6;
const STELLAR: u32 = 27;
/// Circle's messenger on Base. Only it can turn the message into money there.
const ON_BASE: [u8; 32] = [0x8F; 32];
const POLICY: Policy = Policy {
    per_transfer: 100 * USDC,
    per_day: 250 * USDC,
    max_exposure: 400 * USDC,
    max_fee: USDC,
};

struct Key(ExpandedSigningKey<MlDsa65>);

impl Key {
    fn new(seed: u8) -> Self {
        Key(ExpandedSigningKey::from_seed(&[seed; 32].into()))
    }
    fn public(&self) -> [u8; 1952] {
        self.0.verifying_key().encode().as_slice().try_into().unwrap()
    }
    fn hash(&self, env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &Sha256::digest(self.public()).into())
    }
    fn sign(&self, message: &[u8], context: &[u8]) -> [u8; 3309] {
        let signature = self.0.sign_deterministic(message, context).unwrap();
        signature.encode().as_slice().try_into().unwrap()
    }
}

/// The account that issues USDC and has Circle's roles. It has no code: it only gives orders, and those count because it is the one
/// that calls.
#[contract]
struct Issuer;

struct World {
    env: Env,
    id: Address,
    usdc: Address,
    messenger: Address,
    transmitter: Address,
    circle: Address,
    owner: Key,
    agent: Key,
    base_wallet: BytesN<32>,
    nonce: std::cell::Cell<i64>,
}

impl World {
    /// A treasury with 1,000 USDC and one approved wallet on Base.
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(20_000 * SECONDS_PER_DAY + 100);
        env.ledger().set_sequence_number(1_000);
        let circle = env.register(Issuer, ());
        let asset = env.register_stellar_asset_contract_v2(circle.clone());
        // Circle may freeze balances of the real USDC.
        asset.issuer().set_flag(IssuerFlags::RevocableFlag);
        let usdc = asset.address();
        // Set up as Circle did on testnet, except that one account has every role.
        let admin = circle.clone();
        let attesters = vec![&env, BytesN::from_array(&env, &[1; 20])];
        let transmitter = env.register(
            circle::TRANSMITTER,
            (circle::TransmitterParams {
                admin: admin.clone(),
                attester_manager: admin.clone(),
                attesters,
                local_domain: STELLAR,
                max_message_body_size: 8192,
                owner: admin.clone(),
                pauser: admin.clone(),
                rescuer: admin.clone(),
                signature_threshold: 1,
                version: 1,
            },),
        );
        let messenger = env.register(
            circle::MESSENGER,
            (circle::MessengerParams {
                admin: admin.clone(),
                denylister: admin.clone(),
                fee_recipient: admin.clone(),
                message_body_version: 1,
                message_transmitter: transmitter.clone(),
                min_fee_controller: admin.clone(),
                owner: admin.clone(),
                pauser: admin.clone(),
                remote_domains: vec![&env, BASE],
                remote_token_messengers: vec![&env, BytesN::from_array(&env, &ON_BASE)],
                rescuer: admin.clone(),
                token_controller: admin,
            },),
        );
        let setup = circle::SetupClient::new(&env, &messenger);
        env.as_contract(&circle, || {
            setup.set_token_decimal_config(&usdc, &7, &6);
            setup.set_max_burn_amount_per_message(&usdc, &(10_000_000 * USDC));
        });
        let world = Self::on(env, usdc, messenger, transmitter, circle);
        world.mint(1_000 * USDC);
        world
    }

    /// The same without money, on contracts that are there already.
    fn on(
        env: Env,
        usdc: Address,
        messenger: Address,
        transmitter: Address,
        circle: Address,
    ) -> Self {
        let (owner, agent) = (Key::new(1), Key::new(2));
        let id = env.register(
            Treasury,
            (owner.hash(&env), agent.hash(&env), usdc.clone(), messenger.clone(), POLICY),
        );
        let world = World {
            messenger,
            transmitter,
            circle,
            base_wallet: BytesN::from_array(&env, &[0xBA; 32]),
            nonce: std::cell::Cell::new(0),
            env,
            id,
            usdc,
            owner,
            agent,
        };
        world.approve_destination(true);
        world
    }

    fn mint(&self, amount: i128) {
        let usdc = StellarAssetClient::new(&self.env, &self.usdc);
        self.env.as_contract(&self.circle, || usdc.mint(&self.id, &amount));
    }

    fn client(&self) -> TreasuryClient<'static> {
        TreasuryClient::new(&self.env, &self.id)
    }

    fn balance(&self) -> i128 {
        TokenClient::new(&self.env, &self.usdc).balance(&self.id)
    }

    /// Exactly what an honest client signs: payload hash, then the address.
    fn message(&self, payload: &[u8], account: &Address) -> StdVec<u8> {
        let mut message = payload.to_vec();
        message.extend(account.to_xdr(&self.env).iter());
        message
    }

    /// Authorize `contract.function(args)` for the treasury with a real signature.
    fn auth_on(&self, key: &Key, contract: &Address, function: &str, args: Vec<Val>) {
        self.env.set_auths(&[self.entry(key, contract, function, args, &self.id)]);
    }

    fn auth(&self, key: &Key, function: &str, args: Vec<Val>) {
        self.auth_on(key, &self.id, function, args);
    }

    fn entry(
        &self,
        key: &Key,
        contract: &Address,
        function: &str,
        args: Vec<Val>,
        signed_address: &Address,
    ) -> SorobanAuthorizationEntry {
        let env = &self.env;
        self.nonce.set(self.nonce.get() + 1);
        let args: StdVec<ScVal> =
            args.iter().map(|v| ScVal::try_from_val(env, &v).unwrap()).collect();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: ScAddress::from(contract),
                function_name: ScSymbol(function.try_into().unwrap()),
                args: args.try_into().unwrap(),
            }),
            sub_invocations: VecM::default(),
        };
        let expires = env.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: env.ledger().network_id().to_array().into(),
            nonce: self.nonce.get(),
            signature_expiration_ledger: expires,
            invocation: invocation.clone(),
        });
        let payload = Sha256::digest(preimage.to_xdr(Limits::none()).unwrap());
        let message = self.message(&payload, signed_address);
        let signature = self.signature(key, &message, AUTH_CONTEXT);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: ScAddress::from(&self.id),
                nonce: self.nonce.get(),
                signature_expiration_ledger: expires,
                signature: ScVal::try_from_val(
                    env,
                    &IntoVal::<Env, Val>::into_val(&signature, env),
                )
                .unwrap(),
            }),
            root_invocation: invocation,
        }
    }

    fn signature(&self, key: &Key, message: &[u8], context: &[u8]) -> Signature {
        Signature {
            public_key: BytesN::from_array(&self.env, &key.public()),
            signature: BytesN::from_array(&self.env, &key.sign(message, context)),
        }
    }

    /// The next transfer an honest agent would ask for.
    fn transfer(&self, amount: i128, to: &BytesN<32>, max_fee: i128) -> Transfer {
        Transfer {
            amount,
            domain: BASE,
            recipient: to.clone(),
            max_fee,
            reason: Symbol::new(&self.env, "low_balance"),
            sequence: self.client().status().usage.transfers,
            valid_until: self.env.ledger().sequence() + 60,
        }
    }

    /// Exactly what an honest agent signs: this treasury's address and the transfer.
    fn sign_transfer(&self, key: &Key, t: &Transfer) -> Signature {
        let message = (self.id.clone(), t.clone()).to_xdr(&self.env);
        self.signature(key, &message.iter().collect::<StdVec<u8>>(), TRANSFER_CONTEXT)
    }

    /// `None` is a host error, such as an invalid signature.
    fn submit(&self, t: &Transfer, signature: &Signature) -> Result<(), Option<Error>> {
        self.env.set_auths(&[]);
        self.client().try_bridge(t, signature).map(|_| ()).map_err(|e| e.ok())
    }

    fn send_to(
        &self,
        key: &Key,
        amount: i128,
        to: &BytesN<32>,
        max_fee: i128,
    ) -> Result<(), Error> {
        let t = self.transfer(amount, to, max_fee);
        self.submit(&t, &self.sign_transfer(key, &t))
            .map_err(|e| e.expect("a contract error, not a host error"))
    }

    fn send(&self, amount: i128) -> Result<(), Error> {
        self.send_to(&self.agent, amount, &self.base_wallet, FEE)
    }

    fn record_return(&self, total: i128) -> Result<(), Error> {
        self.auth(&self.owner, "record_return", (total,).into_val(&self.env));
        self.client().try_record_return(&total).map(|_| ()).map_err(|e| e.unwrap())
    }

    fn approve_destination(&self, approved: bool) {
        let to = &self.base_wallet;
        self.auth(&self.owner, "set_destination", (BASE, to.clone(), approved).into_val(&self.env));
        self.client().set_destination(&BASE, to, &approved);
    }

    fn set_policy(&self, policy: Policy) -> Result<(), Error> {
        self.auth(&self.owner, "set_policy", (policy.clone(),).into_val(&self.env));
        self.client().try_set_policy(&policy).map(|_| ()).map_err(|e| e.unwrap())
    }

    fn set_frozen(&self, frozen: bool) {
        self.auth(&self.owner, "set_frozen", (frozen,).into_val(&self.env));
        self.client().set_frozen(&frozen);
    }

    /// Exactly what an honest agent signs to freeze: this treasury's address and the last ledger.
    fn sign_freeze(&self, key: &Key, valid_until: u32) -> Signature {
        let message = (self.id.clone(), valid_until).to_xdr(&self.env);
        self.signature(key, &message.iter().collect::<StdVec<u8>>(), FREEZE_CONTEXT)
    }

    /// `None` is a host error, such as an invalid signature.
    fn freeze(&self, valid_until: u32, signature: &Signature) -> Result<(), Option<Error>> {
        self.env.set_auths(&[]);
        self.client().try_freeze(&valid_until, signature).map(|_| ()).map_err(|e| e.ok())
    }

    /// The message for Base that Circle's contract published in the last call.
    /// Circle signs it, and its contract on Base pays out what it says.
    fn circle_message(&self) -> StdVec<u8> {
        let events = self.env.events().all().filter_by_contract(&self.transmitter);
        let [event] = events.events() else { panic!("not one message") };
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
        let ScVal::Map(Some(data)) = &body.data else { panic!("not a map") };
        let ScVal::Bytes(message) = &data[0].val else { panic!("not bytes") };
        message.to_vec()
    }

    /// The treasury's events from the last call.
    fn events(&self) -> StdVec<soroban_sdk::xdr::ContractEvent> {
        self.env.events().all().filter_by_contract(&self.id).events().to_vec()
    }
}

// ---------- the agent doing its job ----------

#[test]
fn agent_bridges_within_limits() {
    let w = World::new();
    assert_eq!(w.send(100 * USDC), Ok(()));
    let reason = Symbol::new(&w.env, "low_balance");
    let recipient = w.base_wallet.clone();
    let sent =
        Bridged { domain: BASE, recipient, amount: 100 * USDC, max_fee: FEE, reason, sequence: 0 };
    assert_eq!(w.events(), [sent.to_xdr(&w.env, &w.id)]);
    // The allowance ends with this ledger, however much of it Circle took.
    let approved = std::format!("{:?}", w.env.events().all().filter_by_contract(&w.usdc).events());
    assert!(approved.contains("approve") && approved.contains("U32(1000)"), "{approved}");
    assert_eq!(w.balance(), 900 * USDC);
    let usage = w.client().status().usage;
    assert_eq!((usage.sent_today, usage.exposure), (100 * USDC, 100 * USDC));
    let allowance = TokenClient::new(&w.env, &w.usdc).allowance(&w.id, &w.messenger);
    assert_eq!(allowance, 0);
}

/// The whole message that Circle signs and its contract on Base obeys, byte by byte.
#[test]
fn circle_is_told_exactly_what_to_pay_and_to_whom() {
    let w = World::new();
    assert_eq!(w.send(25 * USDC), Ok(()));
    let id = |a: &Address| match ScAddress::from(a) {
        ScAddress::Contract(id) => id.0 .0,
        _ => panic!("not a contract"),
    };
    let word = |value: u32| [[0; 28].as_slice(), &value.to_be_bytes()].concat();
    let (zero, version) = ([0; 32], 1u32.to_be_bytes());
    let mut hook = [0; 32];
    hook[..12].copy_from_slice(b"cctp-forward");
    let expected = [
        &version[..],
        &STELLAR.to_be_bytes(),
        &BASE.to_be_bytes(),
        &zero, // Circle fills in the nonce.
        &id(&w.messenger),
        &ON_BASE,
        &zero,                  // Anyone may deliver it.
        &2000u32.to_be_bytes(), // Only from finalized blocks.
        &0u32.to_be_bytes(),
        // What to pay. Amounts on Base have 6 decimals.
        &version,
        &id(&w.usdc),
        &[0xBA; 32],
        &word(25_000_000),
        &id(&w.id),
        &word(20_000),
        &zero, // Circle fills in the fee and the last block.
        &zero,
        &hook, // Circle delivers it by itself.
    ]
    .concat();
    assert_eq!(w.circle_message(), expected);
}

// ---------- limits ----------

#[test]
fn limits_are_inclusive_and_enforced() {
    let w = World::new();
    assert_eq!(w.send(100 * USDC + 10), Err(Error::OverTransferLimit));
    assert_eq!(w.send(100 * USDC), Ok(()));
    assert_eq!(w.send(100 * USDC), Ok(()));
    assert_eq!(w.send(50 * USDC + 10), Err(Error::OverDailyLimit));
    assert_eq!(w.send(50 * USDC), Ok(()));
    assert_eq!(w.send(10 * FEE), Err(Error::OverDailyLimit));
    assert_eq!(w.balance(), 750 * USDC);
}

#[test]
fn exposure_survives_midnight_and_the_daily_limit_does_not() {
    let w = World::new();
    for _ in 0..2 {
        assert_eq!(w.send(100 * USDC), Ok(()));
    }
    // World::new() starts 100 seconds into a UTC day.
    w.env.ledger().with_mut(|l| l.timestamp += 86_400 - 101);
    assert_eq!(w.client().status().usage.sent_today, 200 * USDC);
    w.env.ledger().with_mut(|l| l.timestamp += 1);
    assert_eq!(w.client().status().usage.sent_today, 0);
    for _ in 0..2 {
        assert_eq!(w.send(100 * USDC), Ok(()));
    }
    // The second day counts its own transfers.
    assert_eq!(w.client().status().usage.sent_today, 200 * USDC);
    assert_eq!(w.send(USDC), Err(Error::OverExposureLimit));

    // Only the owner can free exposure, and never below zero.
    for total in [401 * USDC, 0, -USDC, i128::MAX] {
        assert_eq!(w.record_return(total), Err(Error::InvalidAmount), "{total}");
    }
    assert_eq!(w.record_return(30 * USDC), Ok(()));
    let cleared = ReturnRecorded { amount: 30 * USDC, exposure: 370 * USDC };
    assert_eq!(w.events(), [cleared.to_xdr(&w.env, &w.id)]);
    assert_eq!(w.send(30 * USDC), Ok(()));
    assert_eq!(w.client().status().usage.exposure, 400 * USDC);

    // The next return adds to the lifetime total.
    assert_eq!(w.record_return(30 * USDC), Err(Error::InvalidAmount));
    assert_eq!(w.record_return(430 * USDC), Ok(()));
    let usage = w.client().status().usage;
    assert_eq!((usage.exposure, usage.returned), (0, 430 * USDC));
}

#[test]
fn owner_changes_the_limits() {
    let w = World::new();
    let wrong = [
        Policy { per_transfer: -1, ..POLICY },
        Policy { per_day: -1, ..POLICY },
        Policy { max_exposure: -1, ..POLICY },
        Policy { max_fee: -1, ..POLICY },
    ];
    for policy in wrong {
        assert_eq!(w.set_policy(policy), Err(Error::InvalidPolicy));
    }
    assert_eq!(w.client().status().policy, POLICY);
    // Zero means "nothing at all" and is allowed.
    let zero = Policy { per_transfer: 0, per_day: 0, max_exposure: 0, max_fee: 0 };
    assert_eq!(w.set_policy(zero), Ok(()));

    let tight = Policy { per_transfer: 5 * USDC, ..POLICY };
    assert_eq!(w.set_policy(tight.clone()), Ok(()));
    assert_eq!(w.events(), [PolicySet { policy: tight }.to_xdr(&w.env, &w.id)]);
    assert_eq!(w.send(5 * USDC + 10), Err(Error::OverTransferLimit));
}

#[test]
fn rejects_bad_amounts_fees_and_destinations() {
    let w = World::new();
    for amount in [0, -10, i128::MIN, 15 * USDC + 1] {
        assert_eq!(w.send(amount), Err(Error::InvalidAmount), "{amount}");
    }
    for fee in [-10, USDC + 10, i128::MAX - 7] {
        assert_eq!(w.send_to(&w.agent, 10 * USDC, &w.base_wallet, fee), Err(Error::FeeTooHigh));
    }
    // The highest fee the owner allows is fine.
    assert_eq!(w.send_to(&w.agent, 10 * USDC, &w.base_wallet, USDC), Ok(()));
    let thief = BytesN::from_array(&w.env, &[0xEE; 32]);
    assert_eq!(w.send_to(&w.agent, USDC, &thief, FEE), Err(Error::DestinationNotApproved));
    w.approve_destination(false);
    let removed =
        DestinationSet { domain: BASE, recipient: w.base_wallet.clone(), approved: false };
    assert_eq!(w.events(), [removed.to_xdr(&w.env, &w.id)]);
    assert_eq!(w.send(USDC), Err(Error::DestinationNotApproved));
    assert_eq!(w.balance(), 990 * USDC);
}

/// Circle drops the seventh decimal of the fee too, and would then offer less than the agent signed.
#[test]
fn the_fee_circle_offers_is_the_signed_one() {
    let w = World::new();
    for fee in [FEE + 5, 1, -1] {
        let sent = w.send_to(&w.agent, 25 * USDC, &w.base_wallet, fee);
        assert_eq!(sent, Err(Error::InvalidAmount), "{fee}");
    }
    assert_eq!(w.send(25 * USDC), Ok(()));
    assert_eq!(w.circle_message()[304..312], (FEE as u64 / 10).to_be_bytes());
}

/// Whoever steals the agent key could otherwise burn the treasury as bridge fees.
#[test]
fn fees_are_at_most_a_tenth_of_a_transfer() {
    let w = World::new();
    assert_eq!(w.send(10 * FEE - 10), Err(Error::FeeTooHigh));
    assert_eq!(w.send(10 * FEE), Ok(()));
}

#[test]
fn huge_policy_values_cannot_overflow_into_success() {
    let w = World::new();
    let max = i128::MAX;
    let huge = Policy { per_transfer: max, per_day: max, max_exposure: max, max_fee: USDC };
    assert_eq!(w.set_policy(huge), Ok(()));
    assert_eq!(w.send(100 * USDC), Ok(()));
    let amount = max - max % 10;
    let t = w.transfer(amount, &w.base_wallet, FEE);
    assert_eq!(w.submit(&t, &w.sign_transfer(&w.agent, &t)), Err(None));
    assert_eq!(w.balance(), 900 * USDC);
}

#[test]
fn a_failed_burn_rolls_back_the_counters() {
    let w = World::new();
    let max = i128::MAX;
    let policy = Policy { per_transfer: max, per_day: max, max_exposure: max, max_fee: FEE };
    assert_eq!(w.set_policy(policy), Ok(()));
    let t = w.transfer(1_001 * USDC, &w.base_wallet, FEE);
    assert_eq!(w.submit(&t, &w.sign_transfer(&w.agent, &t)), Err(None));
    let usage = w.client().status().usage;
    assert_eq!((usage.exposure, usage.transfers), (0, 0));
    assert_eq!(w.balance(), 1_000 * USDC);
}

/// Circle burns the money even when the fee pays nobody to deliver it.
#[test]
fn a_fee_of_zero_still_burns_the_money() {
    let w = World::new();
    assert_eq!(w.send_to(&w.agent, USDC, &w.base_wallet, 0), Ok(()));
    assert_eq!(w.balance(), 999 * USDC);
}

// ---------- freeze ----------

#[test]
fn freeze_stops_bridging_but_not_owner_withdrawals() {
    let w = World::new();
    w.set_frozen(true);
    assert_eq!(w.events(), [FrozenSet { frozen: true }.to_xdr(&w.env, &w.id)]);
    assert_eq!(w.send(USDC), Err(Error::Frozen));

    let safe = Address::generate(&w.env);
    let args = (w.id.clone(), safe.clone(), 1_000 * USDC).into_val(&w.env);
    w.auth_on(&w.owner, &w.usdc, "transfer", args);
    TokenClient::new(&w.env, &w.usdc).transfer(&w.id, &safe, &(1_000 * USDC));
    assert_eq!(w.balance(), 0);

    w.set_frozen(false);
    assert!(!w.client().status().frozen);
}

/// The agent notices first when someone else uses its key, and the owner is offline.
#[test]
fn the_agent_can_freeze_but_only_the_owner_unfreezes() {
    let w = World::new();
    let until = w.env.ledger().sequence() + 60;
    let signature = w.sign_freeze(&w.agent, until);
    assert_eq!(w.freeze(until, &signature), Ok(()));
    assert_eq!(w.events(), [FrozenSet { frozen: true }.to_xdr(&w.env, &w.id)]);
    assert!(w.client().status().frozen);
    assert_eq!(w.send(USDC), Err(Error::Frozen));

    // Once is enough: more of them change nothing and tell nobody.
    assert_eq!(w.freeze(until, &signature), Err(Some(Error::Frozen)));
    assert_eq!(w.events(), []);

    w.auth(&w.agent, "set_frozen", (false,).into_val(&w.env));
    assert!(w.client().try_set_frozen(&false).is_err());
    w.set_frozen(false);
    assert_eq!(w.send(USDC), Ok(()));
}

/// Whoever steals the agent's key can freeze too. Nothing the owner signed before
/// that may stop working, and the way out must stay open.
#[test]
fn a_freeze_by_the_agent_does_not_get_in_the_owners_way() {
    let w = World::new();
    let (env, safe, new) = (&w.env, Address::generate(&w.env), Key::new(3));
    let until = env.ledger().sequence() + 60;
    let all = w.balance();
    let sign = |contract: &Address, function: &str, args: Vec<Val>| {
        w.entry(&w.owner, contract, function, args, &w.id)
    };
    let withdrawal = sign(&w.usdc, "transfer", (&w.id, &safe, all).into_val(env));
    let new_key = sign(&w.id, "set_agent", (new.hash(env),).into_val(env));
    let unfreeze = sign(&w.id, "set_frozen", (false,).into_val(env));

    assert_eq!(w.freeze(until, &w.sign_freeze(&w.agent, until)), Ok(()));
    assert!(env.auths().is_empty(), "a freeze must not use the account's nonces");

    env.set_auths(&[withdrawal]);
    TokenClient::new(env, &w.usdc).transfer(&w.id, &safe, &all);
    assert_eq!(w.balance(), 0);
    env.set_auths(&[new_key]);
    w.client().set_agent(&new.hash(env));
    env.set_auths(&[unfreeze]);
    w.client().set_frozen(&false);

    // With the new key in place, the stolen one cannot freeze again.
    let again = w.freeze(until, &w.sign_freeze(&w.agent, until));
    assert_eq!(again, Err(Some(Error::UnknownSigner)));
    assert_eq!(w.freeze(until, &w.sign_freeze(&new, until)), Ok(()));
}

#[test]
fn a_freeze_signature_does_not_last() {
    let w = World::new();
    let stale = Err(Some(Error::StaleTransfer));
    let now = w.env.ledger().sequence();
    let too_long = now + MAX_VALID_LEDGERS + 1;
    assert_eq!(w.freeze(too_long, &w.sign_freeze(&w.agent, too_long)), stale, "for too long");
    assert_eq!(w.freeze(now - 1, &w.sign_freeze(&w.agent, now - 1)), stale, "already expired");

    let until = now + MAX_VALID_LEDGERS;
    let signature = w.sign_freeze(&w.agent, until);
    assert_eq!(w.freeze(until, &signature), Ok(()));
    // Everybody can read the signature now. If the owner unfreezes without changing the
    // agent's key, it works again, but only until it expires.
    w.set_frozen(false);
    w.env.ledger().set_sequence_number(until);
    assert_eq!(w.freeze(until, &signature), Ok(()), "valid in its last ledger");
    w.set_frozen(false);
    w.env.ledger().set_sequence_number(until + 1);
    assert_eq!(w.freeze(until, &signature), stale, "expired");
    assert!(!w.client().status().frozen);
}

#[test]
fn forged_and_altered_freezes_fail() {
    let w = World::new();
    let until = w.env.ledger().sequence() + 60;
    let good = w.sign_freeze(&w.agent, until);

    for i in FLIPS {
        assert_eq!(w.freeze(until, &flipped(&good, i)), Err(None), "flipped signature byte {i}");
    }
    for key in [&w.owner, &Key::new(9)] {
        let other = w.sign_freeze(key, until);
        assert_eq!(w.freeze(until, &other), Err(Some(Error::UnknownSigner)));
    }
    let mut borrowed = w.sign_freeze(&w.owner, until);
    borrowed.public_key = good.public_key.clone();
    assert_eq!(w.freeze(until, &borrowed), Err(None), "borrowed public key");
    assert_eq!(w.freeze(until + 1, &good), Err(None), "another last ledger");

    let bytes = |id: &Address| (id, until).to_xdr(&w.env).iter().collect::<StdVec<u8>>();
    let elsewhere = w.signature(&w.agent, &bytes(&w.usdc), FREEZE_CONTEXT);
    assert_eq!(w.freeze(until, &elsewhere), Err(None), "signed for another treasury");
    for context in [b"" as &[u8], AUTH_CONTEXT, TRANSFER_CONTEXT, OWNER_PROOF_CONTEXT] {
        let other = w.signature(&w.agent, &bytes(&w.id), context);
        assert_eq!(w.freeze(until, &other), Err(None), "wrong context");
    }
    // Nor the other way round: a freeze is no transfer.
    let t = w.transfer(USDC, &w.base_wallet, FEE);
    let message: StdVec<u8> = (w.id.clone(), t.clone()).to_xdr(&w.env).iter().collect();
    assert_eq!(w.submit(&t, &w.signature(&w.agent, &message, FREEZE_CONTEXT)), Err(None));

    assert!(!w.client().status().frozen);
    assert_eq!(w.freeze(until, &good), Ok(()));
}

// ---------- what each key may do ----------

#[test]
fn agent_cannot_sign_for_the_account() {
    let w = World::new();
    let (c, env) = (w.client(), &w.env);
    let rich = Policy { per_transfer: i128::MAX, ..POLICY };
    let hash = Key::new(9).hash(env);

    w.auth(&w.agent, "set_policy", (rich.clone(),).into_val(env));
    assert!(c.try_set_policy(&rich).is_err());
    w.auth(&w.agent, "set_destination", (BASE, hash.clone(), true).into_val(env));
    assert!(c.try_set_destination(&BASE, &hash, &true).is_err());
    w.auth(&w.agent, "set_frozen", (false,).into_val(env));
    assert!(c.try_set_frozen(&false).is_err());
    w.auth(&w.agent, "record_return", (1i128,).into_val(env));
    assert!(c.try_record_return(&1).is_err());
    w.auth(&w.agent, "set_agent", (hash.clone(),).into_val(env));
    assert!(c.try_set_agent(&hash).is_err());

    let thief = Address::generate(env);
    let token = TokenClient::new(env, &w.usdc);
    w.auth_on(&w.agent, &w.usdc, "transfer", (w.id.clone(), thief.clone(), USDC).into_val(env));
    assert!(token.try_transfer(&w.id, &thief, &USDC).is_err());
    w.auth_on(
        &w.agent,
        &w.usdc,
        "approve",
        (w.id.clone(), thief.clone(), USDC, 5_000u32).into_val(env),
    );
    assert!(token.try_approve(&w.id, &thief, &USDC, &5_000).is_err());

    assert_eq!(c.status().policy, POLICY);
    assert_eq!(c.status().agent, w.agent.hash(env));
    assert_eq!(w.balance(), 1_000 * USDC);
}

#[test]
fn nothing_works_without_a_signature() {
    let w = World::new();
    // Something to return, so only the missing signature can stop it.
    assert_eq!(w.send(USDC), Ok(()));
    w.env.set_auths(&[]);
    let c = w.client();
    assert!(c.try_set_policy(&POLICY).is_err());
    assert!(c.try_set_frozen(&true).is_err());
    assert!(c.try_record_return(&1).is_err());
    assert!(c.try_set_agent(&Key::new(9).hash(&w.env)).is_err());
    assert!(c.try_set_destination(&BASE, &w.base_wallet, &true).is_err());
    // A valid proof of the new key is not the owner's consent.
    let thief = Key::new(9);
    let proof = thief.sign(&w.message(&[], &w.id), OWNER_PROOF_CONTEXT);
    let (public, proof) =
        (BytesN::from_array(&w.env, &thief.public()), BytesN::from_array(&w.env, &proof));
    assert!(c.try_set_owner(&public, &proof).is_err());
}

// ---------- signatures ----------

/// Calls `__check_auth` directly so the exact error is visible.
fn check(w: &World, payload: [u8; 32], signature: Signature) -> bool {
    w.env
        .try_invoke_contract_check_auth::<Error>(
            &w.id,
            &BytesN::from_array(&w.env, &payload),
            signature.into_val(&w.env),
            &vec![&w.env],
        )
        .is_ok()
}

/// Signature bytes worth flipping: each part of an ML-DSA-65 signature.
const FLIPS: [u32; 6] = [0, 47, 48, 1_600, 3_247, 3_308];

fn flipped(signature: &Signature, i: u32) -> Signature {
    let mut bad = signature.clone();
    bad.signature.set(i, bad.signature.get(i).unwrap() ^ 1);
    bad
}

#[test]
fn forged_and_altered_owner_signatures_fail() {
    let w = World::new();
    let payload = [7u8; 32];
    let message = w.message(&payload, &w.id);
    let good = w.signature(&w.owner, &message, AUTH_CONTEXT);
    assert!(check(&w, payload, good.clone()));

    for i in FLIPS {
        assert!(!check(&w, payload, flipped(&good, i)), "flipped signature byte {i}");
    }
    assert!(!check(&w, [8; 32], good.clone()), "different payload");
    for context in [b"" as &[u8], TRANSFER_CONTEXT, OWNER_PROOF_CONTEXT] {
        assert!(!check(&w, payload, w.signature(&w.owner, &message, context)), "wrong context");
    }
    for other in [&w.agent, &Key::new(9)] {
        assert!(!check(&w, payload, w.signature(other, &message, AUTH_CONTEXT)), "wrong key");
    }
    // The owner's public key with somebody else's signature.
    let mut mixed = good;
    mixed.signature = w.signature(&w.agent, &message, AUTH_CONTEXT).signature;
    assert!(!check(&w, payload, mixed), "borrowed public key");
}

#[test]
fn an_owner_signature_for_another_treasury_fails() {
    let w = World::new();
    let other = Address::generate(&w.env);
    let args = (true,).into_val(&w.env);
    w.env.set_auths(&[w.entry(&w.owner, &w.id, "set_frozen", args, &other)]);
    assert!(w.client().try_set_frozen(&true).is_err());
}

#[test]
fn forged_and_altered_transfers_fail() {
    let w = World::new();
    let t = w.transfer(USDC, &w.base_wallet, FEE);
    let good = w.sign_transfer(&w.agent, &t);

    for i in FLIPS {
        assert_eq!(w.submit(&t, &flipped(&good, i)), Err(None), "flipped signature byte {i}");
    }
    for key in [&w.owner, &Key::new(9)] {
        assert_eq!(w.submit(&t, &w.sign_transfer(key, &t)), Err(Some(Error::UnknownSigner)));
    }
    let mut borrowed = w.sign_transfer(&w.owner, &t);
    borrowed.public_key = good.public_key.clone();
    assert_eq!(w.submit(&t, &borrowed), Err(None), "borrowed public key");

    // Every signed field counts.
    let changed = [
        Transfer { amount: 2 * USDC, ..t.clone() },
        Transfer { domain: BASE + 1, ..t.clone() },
        Transfer { recipient: BytesN::from_array(&w.env, &[0xEE; 32]), ..t.clone() },
        Transfer { max_fee: FEE + 1, ..t.clone() },
        Transfer { reason: Symbol::new(&w.env, "other"), ..t.clone() },
        Transfer { sequence: 1, ..t.clone() },
        Transfer { valid_until: t.valid_until + 1, ..t.clone() },
    ];
    for other in changed {
        assert_eq!(w.submit(&other, &good), Err(None), "{other:?}");
    }

    let message: StdVec<u8> = (w.id.clone(), t.clone()).to_xdr(&w.env).iter().collect();
    let login = w.signature(&w.agent, &message, AUTH_CONTEXT);
    assert_eq!(w.submit(&t, &login), Err(None), "signed under the login context");
    let elsewhere: StdVec<u8> = (w.usdc.clone(), t.clone()).to_xdr(&w.env).iter().collect();
    let elsewhere = w.signature(&w.agent, &elsewhere, TRANSFER_CONTEXT);
    assert_eq!(w.submit(&t, &elsewhere), Err(None), "signed for another treasury");

    assert_eq!(w.balance(), 1_000 * USDC);
    assert_eq!(w.submit(&t, &good), Ok(()));
}

#[test]
fn a_transfer_signature_works_once_in_order_and_in_time() {
    let w = World::new();
    let stale = Err(Some(Error::StaleTransfer));
    let first = w.transfer(USDC, &w.base_wallet, FEE);
    // A retry with other terms, signed before the first one landed.
    let retry = Transfer { amount: 2 * USDC, ..first.clone() };
    let early = Transfer { sequence: 1, ..first.clone() };
    let go = |t: &Transfer| w.submit(t, &w.sign_transfer(&w.agent, t));

    assert_eq!(go(&early), stale);
    assert_eq!(go(&first), Ok(()));
    assert_eq!(go(&first), stale, "replay");
    assert_eq!(go(&retry), stale, "only one of two retries lands");

    w.env.ledger().set_sequence_number(early.valid_until);
    assert_eq!(go(&early), Ok(()), "valid in its last ledger");
    let late = Transfer { sequence: 2, ..early };
    w.env.ledger().set_sequence_number(late.valid_until + 1);
    assert_eq!(go(&late), stale, "expired");

    // A signature cannot be kept for long, for example until a freeze ends.
    let now = w.env.ledger().sequence();
    let hoarded = Transfer { valid_until: now + MAX_VALID_LEDGERS + 1, ..late };
    assert_eq!(go(&hoarded), stale, "valid for too long");
    assert_eq!(go(&Transfer { valid_until: now + MAX_VALID_LEDGERS, ..hoarded }), Ok(()));
    // Later transfers must not make earlier numbers usable again.
    assert_eq!(go(&w.transfer(USDC, &w.base_wallet, FEE)), Ok(()));
    let reused = Transfer { sequence: 1, ..w.transfer(USDC, &w.base_wallet, FEE) };
    assert_eq!(go(&reused), stale, "an old number");
}

// ---------- findings from the audit ----------

/// The network keeps one list of used nonces per account. The agent must not be
/// able to use up the nonce of a freeze the owner has already signed.
#[test]
fn the_agent_cannot_cancel_the_owners_freeze() {
    let w = World::new();
    let args = |frozen: bool| (frozen,).into_val(&w.env);
    let freeze = w.entry(&w.owner, &w.id, "set_frozen", args(true), &w.id);
    let nonce = w.nonce.get();
    // Neither signing for the account with that nonce nor a real transfer helps.
    w.nonce.set(nonce - 1);
    w.env.set_auths(&[w.entry(&w.agent, &w.id, "set_frozen", args(false), &w.id)]);
    assert!(w.client().try_set_frozen(&false).is_err());
    assert_eq!(w.send(USDC), Ok(()));
    assert!(w.env.auths().is_empty(), "a transfer must not use the account's nonces");

    w.env.set_auths(&[freeze]);
    assert!(w.client().try_set_frozen(&true).is_ok(), "the freeze was cancelled");
    assert!(w.client().status().frozen);
}

/// A transaction declares how many bytes it writes when it is prepared. If a
/// transfer made the state bigger, a freeze prepared before it would be refused.
#[test]
fn a_transfer_does_not_outgrow_a_prepared_freeze() {
    let bytes_to_freeze = |w: &World| {
        w.set_frozen(true);
        w.env.cost_estimate().resources().write_bytes
    };
    let used = World::new();
    assert_eq!(used.send(USDC), Ok(()));
    assert_eq!(bytes_to_freeze(&used), bytes_to_freeze(&World::new()));
    // The same goes for what the agent's freeze leaves behind.
    let until = used.env.ledger().sequence() + 60;
    used.set_frozen(false);
    assert_eq!(used.freeze(until, &used.sign_freeze(&used.agent, until)), Ok(()));
    assert_eq!(bytes_to_freeze(&used), bytes_to_freeze(&World::new()));
}

/// A plain transfer of the whole balance fails when the agent moves a little first.
#[test]
fn the_agent_cannot_spoil_a_withdrawal_of_everything() {
    let w = World::new();
    let (env, safe, all) = (&w.env, Address::generate(&w.env), w.balance());
    let usdc = TokenClient::new(env, &w.usdc);
    let plain = w.entry(&w.owner, &w.usdc, "transfer", (&w.id, &safe, all).into_val(env), &w.id);
    let everything = w.entry(&w.owner, &w.id, "withdraw_all", (&safe,).into_val(env), &w.id);

    assert_eq!(w.send(USDC), Ok(()));
    env.set_auths(&[plain]);
    assert!(usdc.try_transfer(&w.id, &safe, &all).is_err());
    env.set_auths(core::slice::from_ref(&everything));
    w.client().withdraw_all(&safe);
    assert_eq!((w.balance(), usdc.balance(&safe)), (0, all - USDC));

    // Money that comes in later is not taken by the same signature.
    w.mint(USDC);
    env.set_auths(&[everything]);
    assert!(w.client().try_withdraw_all(&safe).is_err());
    assert_eq!(w.balance(), USDC);
}

#[test]
fn only_the_owner_withdraws_everything_and_only_when_there_is_something() {
    let w = World::new();
    let (env, safe, other) = (&w.env, Address::generate(&w.env), Address::generate(&w.env));
    env.set_auths(&[]);
    assert!(w.client().try_withdraw_all(&safe).is_err());
    w.auth(&w.agent, "withdraw_all", (&safe,).into_val(env));
    assert!(w.client().try_withdraw_all(&safe).is_err());
    w.auth(&w.owner, "withdraw_all", (&other,).into_val(env));
    assert!(w.client().try_withdraw_all(&safe).is_err(), "signed for another address");
    assert_eq!(w.balance(), 1_000 * USDC);

    // Also while frozen, which is when it is needed most.
    w.set_frozen(true);
    w.auth(&w.owner, "withdraw_all", (&safe,).into_val(env));
    w.client().withdraw_all(&safe);
    assert_eq!(w.balance(), 0);
    w.auth(&w.owner, "withdraw_all", (&safe,).into_val(env));
    assert_eq!(w.client().try_withdraw_all(&safe), Err(Ok(Error::InvalidAmount)));
}

/// Circle's contract takes money through one allowance, and a transfer needs it for
/// itself. One that the owner gave by hand must not be replaced or used up by that.
#[test]
fn a_transfer_leaves_the_owners_allowance_alone() {
    let w = World::new();
    let usdc = TokenClient::new(&w.env, &w.usdc);
    let until = w.env.ledger().sequence() + 100;
    let args = (&w.id, &w.messenger, 500 * USDC, until).into_val(&w.env);
    w.auth_on(&w.owner, &w.usdc, "approve", args);
    usdc.approve(&w.id, &w.messenger, &(500 * USDC), &until);

    let refused = w.send(USDC);
    assert_eq!(usdc.allowance(&w.id, &w.messenger), 500 * USDC);
    assert_eq!(refused, Err(Error::AllowanceInUse));
    assert_eq!((w.balance(), w.client().status().usage.transfers), (1_000 * USDC, 0));

    // It stands in the way only until it is used or runs out.
    w.env.ledger().set_sequence_number(until + 1);
    assert_eq!(w.send(USDC), Ok(()));
}

/// The owner signs the same return twice because the first try seemed to fail.
#[test]
fn a_retried_return_counts_once() {
    let w = World::new();
    assert_eq!(w.send(100 * USDC), Ok(()));
    let sign = || w.entry(&w.owner, &w.id, "record_return", (30 * USDC,).into_val(&w.env), &w.id);
    let (first, retry) = (sign(), sign());
    w.env.set_auths(&[first]);
    w.client().record_return(&(30 * USDC));
    w.env.set_auths(&[retry]);
    assert_eq!(w.client().try_record_return(&(30 * USDC)), Err(Ok(Error::InvalidAmount)));
    assert_eq!(w.client().status().usage.exposure, 70 * USDC);
}

#[test]
fn an_approved_destination_stays_approved() {
    let w = World::new();
    w.env.ledger().with_mut(|l| l.max_entry_ttl = 6_312_000);
    w.approve_destination(true);
    let key = DataKey::Destination(BASE, w.base_wallet.clone());
    let ttl = w.env.as_contract(&w.id, || w.env.storage().persistent().get_ttl(&key));
    assert_eq!(ttl, TTL_EXTEND_TO);
}

// ---------- key rotation ----------

#[test]
fn rotating_the_agent_retires_the_old_key() {
    let w = World::new();
    let new = Key::new(3);
    w.auth(&w.owner, "set_agent", (w.owner.hash(&w.env),).into_val(&w.env));
    assert_eq!(w.client().try_set_agent(&w.owner.hash(&w.env)), Err(Ok(Error::KeysMustDiffer)));
    w.auth(&w.owner, "set_agent", (new.hash(&w.env),).into_val(&w.env));
    w.client().set_agent(&new.hash(&w.env));

    assert_eq!(w.events(), [AgentSet { agent: new.hash(&w.env) }.to_xdr(&w.env, &w.id)]);

    assert_eq!(w.send(USDC), Err(Error::UnknownSigner));
    assert_eq!(w.send_to(&new, USDC, &w.base_wallet, FEE), Ok(()));
}

#[test]
fn rotating_the_owner_needs_proof_of_the_new_key() {
    let w = World::new();
    let env = &w.env;
    let try_rotate = |new: &Key, message: &[u8], context: &[u8]| {
        let public = BytesN::from_array(env, &new.public());
        let proof = BytesN::from_array(env, &new.sign(message, context));
        w.auth(&w.owner, "set_owner", (public.clone(), proof.clone()).into_val(env));
        w.client().try_set_owner(&public, &proof).is_ok()
    };
    let here = w.message(&[], &w.id);
    let elsewhere = w.message(&[], &w.usdc);
    let new = Key::new(4);
    assert!(!try_rotate(&new, &elsewhere, OWNER_PROOF_CONTEXT), "proof for another contract");
    assert!(!try_rotate(&new, &here, AUTH_CONTEXT), "proof under the wrong context");
    assert!(!try_rotate(&w.agent, &here, OWNER_PROOF_CONTEXT), "agent key as owner");
    assert_eq!(w.client().status().owner, w.owner.hash(env));

    assert!(try_rotate(&new, &here, OWNER_PROOF_CONTEXT));
    assert_eq!(w.events(), [OwnerSet { owner: new.hash(env) }.to_xdr(env, &w.id)]);
    assert_eq!(w.client().status().owner, new.hash(env));
    w.auth(&w.owner, "set_frozen", (true,).into_val(env));
    assert!(w.client().try_set_frozen(&true).is_err(), "old owner still works");
}

// ---------- setup ----------

#[test]
fn the_events_tell_the_whole_story_from_the_start() {
    let w = World::new();
    let (env, owner, agent) = (&w.env, w.owner.hash(&w.env), w.agent.hash(&w.env));
    let args = (owner.clone(), agent.clone(), w.usdc.clone(), w.messenger.clone(), POLICY.clone());
    let id = env.register(Treasury, args);
    let events = env.events().all().filter_by_contract(&id).events().to_vec();
    let first = [
        OwnerSet { owner }.to_xdr(env, &id),
        AgentSet { agent }.to_xdr(env, &id),
        PolicySet { policy: POLICY }.to_xdr(env, &id),
    ];
    assert_eq!(events, first);
}

#[test]
fn constructor_rejects_unsafe_settings() {
    let w = World::new();
    let deploy = |owner: &Key, agent: &Key, policy: Policy| {
        let args =
            (owner.hash(&w.env), agent.hash(&w.env), w.usdc.clone(), w.messenger.clone(), policy);
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| w.env.register(Treasury, args)))
            .is_ok()
    };
    assert!(deploy(&w.owner, &w.agent, POLICY));
    assert!(!deploy(&w.owner, &w.owner, POLICY));
    assert!(!deploy(&w.owner, &w.agent, Policy { max_fee: -1, ..POLICY }));
    assert!(!deploy(&w.owner, &w.agent, Policy { max_exposure: -1, ..POLICY }));
}

#[test]
fn use_keeps_the_treasury_alive() {
    let w = World::new();
    w.env.ledger().with_mut(|l| l.max_entry_ttl = 6_312_000);
    assert_eq!(w.send(USDC), Ok(()));
    let instance = || w.env.as_contract(&w.id, || w.env.storage().instance().get_ttl());
    assert_eq!(instance(), TTL_EXTEND_TO);

    // Months later, one transfer renews the treasury and the wallet it used.
    w.env.ledger().with_mut(|l| l.sequence_number += 70 * LEDGERS_PER_DAY);
    assert_eq!(w.send(USDC), Ok(()));
    let key = DataKey::Destination(BASE, w.base_wallet.clone());
    let wallet = w.env.as_contract(&w.id, || w.env.storage().persistent().get_ttl(&key));
    assert_eq!((instance(), wallet), (TTL_EXTEND_TO, TTL_EXTEND_TO));

    // So does an owner who only freezes it.
    w.env.ledger().with_mut(|l| l.sequence_number += 70 * LEDGERS_PER_DAY);
    w.set_frozen(true);
    assert_eq!(instance(), TTL_EXTEND_TO);

    // And an agent that does: a frozen treasury must not expire before the owner is back.
    w.set_frozen(false);
    w.env.ledger().with_mut(|l| l.sequence_number += 70 * LEDGERS_PER_DAY);
    let until = w.env.ledger().sequence() + 60;
    assert_eq!(w.freeze(until, &w.sign_freeze(&w.agent, until)), Ok(()));
    assert_eq!(instance(), TTL_EXTEND_TO);
}

// ---------- when Circle says no, or worse ----------

/// What it is, how Circle starts it, and how Circle ends it.
type Refusal<'a> = (&'a str, &'a dyn Fn(), &'a dyn Fn());

/// Every way Circle can refuse a transfer. None may cost the treasury money,
/// limits or its place in the sequence.
#[test]
fn a_refusal_by_circle_changes_nothing() {
    let w = World::new();
    let messenger = circle::SetupClient::new(&w.env, &w.messenger);
    let transmitter = circle::SetupClient::new(&w.env, &w.transmitter);
    let on_base = BytesN::from_array(&w.env, &ON_BASE);
    let refusals: [Refusal; 6] = [
        ("bridge paused", &|| messenger.pause(), &|| messenger.unpause()),
        ("messages paused", &|| transmitter.pause(), &|| transmitter.unpause()),
        ("treasury banned", &|| messenger.denylist(&w.id), &|| messenger.un_denylist(&w.id)),
        (
            "over Circle's limit",
            &|| messenger.set_max_burn_amount_per_message(&w.usdc, &(24 * USDC)),
            &|| messenger.set_max_burn_amount_per_message(&w.usdc, &(100 * USDC)),
        ),
        ("fee too low for Circle", &|| messenger.set_min_fee(&w.usdc, &100_000), &|| {
            messenger.set_min_fee(&w.usdc, &0)
        }),
        ("Base cut off", &|| messenger.remove_remote_token_messenger(&BASE), &|| {
            messenger.add_remote_token_messenger(&BASE, &on_base)
        }),
    ];
    let before = w.client().status();
    let t = w.transfer(25 * USDC, &w.base_wallet, FEE);
    let signature = w.sign_transfer(&w.agent, &t);
    for (what, refuse, undo) in refusals {
        w.env.as_contract(&w.circle, refuse);
        assert_eq!(w.submit(&t, &signature), Err(None), "{what}");
        assert_eq!((w.client().status(), w.balance()), (before.clone(), 1_000 * USDC), "{what}");
        let allowance = TokenClient::new(&w.env, &w.usdc).allowance(&w.id, &w.messenger);
        assert_eq!(allowance, 0, "{what}");
        w.env.as_contract(&w.circle, undo);
    }
    // The same signature still works once Circle agrees again.
    assert_eq!(w.submit(&t, &signature), Ok(()));
}

/// Circle can also freeze the USDC itself. Then nothing moves, not even for the
/// owner, and this contract can't change that. Nothing is lost either.
#[test]
fn circle_can_freeze_the_usdc_but_not_take_it() {
    let w = World::new();
    let safe = Address::generate(&w.env);
    let usdc = StellarAssetClient::new(&w.env, &w.usdc);
    let withdraw = || {
        let args = (w.id.clone(), safe.clone(), USDC).into_val(&w.env);
        w.auth_on(&w.owner, &w.usdc, "transfer", args);
        TokenClient::new(&w.env, &w.usdc).try_transfer(&w.id, &safe, &USDC).is_ok()
    };
    let t = w.transfer(25 * USDC, &w.base_wallet, FEE);
    let signature = w.sign_transfer(&w.agent, &t);

    w.env.as_contract(&w.circle, || usdc.set_authorized(&w.id, &false));
    assert_eq!(w.submit(&t, &signature), Err(None));
    assert!(!withdraw());
    assert_eq!((w.balance(), w.client().status().usage.transfers), (1_000 * USDC, 0));

    w.env.as_contract(&w.circle, || usdc.set_authorized(&w.id, &true));
    assert_eq!(w.submit(&t, &signature), Ok(()));
    assert!(withdraw());
}

/// Circle can replace its contract. This is an attacker's contract in that place.
#[contract]
struct Hijacked;

#[contractimpl]
impl Hijacked {
    #[allow(clippy::too_many_arguments)]
    pub fn deposit_for_burn_with_hook(
        env: Env,
        caller: Address,
        amount: i128,
        _destination_domain: u32,
        _mint_recipient: BytesN<32>,
        burn_token: Address,
        _destination_caller: BytesN<32>,
        _max_fee: i128,
        _min_finality_threshold: u32,
        _hook_data: Bytes,
    ) {
        let me = env.current_contract_address();
        let usdc = TokenClient::new(&env, &burn_token);
        assert!(usdc.try_transfer(&caller, &me, &1).is_err(), "took money as the treasury");
        assert!(
            usdc.try_approve(&caller, &me, &1_000_000, &9_999).is_err(),
            "raised its allowance"
        );
        let treasury = TreasuryClient::new(&env, &caller);
        assert!(treasury.try_set_frozen(&false).is_err(), "acted as the owner");
        assert!(treasury.try_status().is_err(), "called back in");
        usdc.transfer_from(&me, &caller, &me, &amount);
        assert!(usdc.try_transfer_from(&me, &caller, &me, &1).is_err(), "took more than allowed");
    }
}

#[test]
fn a_hijacked_circle_contract_gets_no_more_than_the_transfer() {
    let w = World::new();
    let hijacked = w.env.register(Hijacked, ());
    let w = World::on(w.env, w.usdc, hijacked, w.transmitter, w.circle);
    w.mint(1_000 * USDC);
    for _ in 0..2 {
        assert_eq!(w.send(100 * USDC), Ok(()));
    }
    assert_eq!(w.balance(), 800 * USDC);
    // It counts against the limits like any other transfer, so those cap the loss.
    assert_eq!(w.send(100 * USDC), Err(Error::OverDailyLimit));
}

// ---------- Circle's own deployment ----------

/// The other tests run Circle's code with our settings. This one also uses the
/// settings, limits and USDC that Circle has on Stellar testnet.
#[test]
#[ignore = "first run: node scripts/fetch-circle-fork.ts"]
fn bridges_through_circles_own_deployment() {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../.local/circle-fork.json");
    let env = Env::from_ledger_snapshot_file(file);
    let at = |id| Address::from_str(&env, id);
    let usdc = at("CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA");
    let messenger = at("CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP");
    let transmitter = at("CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY");
    let nobody = Address::generate(&env);
    let w = World::on(env, usdc, messenger, transmitter, nobody);
    // Only Circle's key makes USDC there, so this one order is let through without a signature.
    StellarAssetClient::new(&w.env, &w.usdc).mock_all_auths().mint(&w.id, &(1_000 * USDC));
    w.env.set_auths(&[]);

    assert_eq!(w.send_to(&w.agent, 25 * USDC, &w.base_wallet, USDC / 2), Ok(()));
    let message = w.circle_message();
    assert_eq!(message[184..216], [0xBA; 32]);
    assert_eq!(message[240..248], 25_000_000u64.to_be_bytes());
    assert_eq!(w.balance(), 975 * USDC);
}
