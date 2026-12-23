extern crate std;
use super::*;
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use mock_messenger::{MockMessenger, MockMessengerClient, FEE};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::{storage::Instance as _, Address as _, Events as _, Ledger as _},
    token::StellarAssetClient,
    vec,
    xdr::{
        HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits, ScAddress,
        ScSymbol, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    },
    IntoVal, TryFromVal, Val,
};
use std::vec::Vec as StdVec;

const USDC: i128 = 10_000_000;
const BASE: u32 = 6;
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

struct World {
    env: Env,
    id: Address,
    usdc: Address,
    bridge: MockMessengerClient<'static>,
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
        let issuer = Address::generate(&env);
        let usdc = env.register_stellar_asset_contract_v2(issuer).address();
        let messenger = env.register(MockMessenger, ());
        Self::on(env, usdc, messenger)
    }

    fn on(env: Env, usdc: Address, messenger: Address) -> Self {
        let (owner, agent) = (Key::new(1), Key::new(2));
        let id = env.register(
            Treasury,
            (owner.hash(&env), agent.hash(&env), usdc.clone(), messenger.clone(), POLICY),
        );
        StellarAssetClient::new(&env, &usdc).mock_all_auths().mint(&id, &(1_000 * USDC));
        env.set_auths(&[]);
        let world = World {
            bridge: MockMessengerClient::new(&env, &messenger),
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

    fn reason(&self) -> Symbol {
        Symbol::new(&self.env, "low_balance")
    }

    fn bridge_args(&self, amount: i128, to: &BytesN<32>, max_fee: i128) -> Vec<Val> {
        (amount, BASE, to.clone(), max_fee, self.reason()).into_val(&self.env)
    }

    fn send_to(
        &self,
        key: &Key,
        amount: i128,
        to: &BytesN<32>,
        max_fee: i128,
    ) -> Result<(), Error> {
        self.auth(key, "bridge", self.bridge_args(amount, to, max_fee));
        match self.client().try_bridge(&amount, &BASE, to, &max_fee, &self.reason()) {
            Ok(_) => Ok(()),
            Err(e) => Err(e.expect("a contract error, not a host error")),
        }
    }

    fn send(&self, amount: i128) -> Result<(), Error> {
        self.send_to(&self.agent, amount, &self.base_wallet, FEE)
    }

    fn approve_destination(&self, approved: bool) {
        let to = &self.base_wallet;
        self.auth(&self.owner, "set_destination", (BASE, to.clone(), approved).into_val(&self.env));
        self.client().set_destination(&BASE, to, &approved);
    }

    fn set_policy(&self, policy: Policy) {
        self.auth(&self.owner, "set_policy", (policy.clone(),).into_val(&self.env));
        self.client().set_policy(&policy);
    }
}

// ---------- the agent doing its job ----------

#[test]
fn agent_bridges_within_limits() {
    let w = World::new();
    assert_eq!(w.send(100 * USDC), Ok(()));
    assert_eq!(w.env.events().all().filter_by_contract(&w.id).events().len(), 1);
    assert_eq!(w.balance(), 900 * USDC);
    assert_eq!(w.bridge.minted(&BASE, &w.base_wallet), 100 * USDC - FEE);
    let usage = w.client().status().usage;
    assert_eq!((usage.sent_today, usage.exposure), (100 * USDC, 100 * USDC));
    // The one-ledger allowance is fully used.
    let allowance = TokenClient::new(&w.env, &w.usdc).allowance(&w.id, &w.bridge.address);
    assert_eq!(allowance, 0);
}

#[test]
fn owner_can_bridge_too() {
    let w = World::new();
    assert_eq!(w.send_to(&w.owner, USDC, &w.base_wallet, FEE), Ok(()));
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
    assert_eq!(w.send(10 + FEE), Err(Error::OverDailyLimit));
    assert_eq!(w.balance(), 750 * USDC);
}

#[test]
fn exposure_survives_midnight_and_the_daily_limit_does_not() {
    let w = World::new();
    for _ in 0..2 {
        assert_eq!(w.send(100 * USDC), Ok(()));
    }
    w.env.ledger().with_mut(|l| l.timestamp += SECONDS_PER_DAY);
    assert_eq!(w.client().status().usage.sent_today, 0);
    for _ in 0..2 {
        assert_eq!(w.send(100 * USDC), Ok(()));
    }
    assert_eq!(w.send(USDC), Err(Error::OverExposureLimit));

    // Only the owner can free exposure, and never below zero.
    w.auth(&w.owner, "record_return", (401 * USDC,).into_val(&w.env));
    assert_eq!(w.client().try_record_return(&(401 * USDC)), Err(Ok(Error::InvalidAmount)));
    w.auth(&w.owner, "record_return", (30 * USDC,).into_val(&w.env));
    w.client().record_return(&(30 * USDC));
    assert_eq!(w.send(30 * USDC), Ok(()));
    assert_eq!(w.client().status().usage.exposure, 400 * USDC);
}

#[test]
fn rejects_bad_amounts_fees_and_destinations() {
    let w = World::new();
    for amount in [0, -10, i128::MIN, 15 * USDC + 1] {
        assert_eq!(w.send(amount), Err(Error::InvalidAmount), "{amount}");
    }
    for fee in [-1, USDC + 1, i128::MAX] {
        assert_eq!(w.send_to(&w.agent, 10 * USDC, &w.base_wallet, fee), Err(Error::FeeTooHigh));
    }
    // A fee that eats the whole transfer.
    assert_eq!(w.send_to(&w.agent, USDC, &w.base_wallet, USDC), Err(Error::FeeTooHigh));
    let thief = BytesN::from_array(&w.env, &[0xEE; 32]);
    assert_eq!(w.send_to(&w.agent, USDC, &thief, FEE), Err(Error::DestinationNotApproved));
    w.approve_destination(false);
    assert_eq!(w.send(USDC), Err(Error::DestinationNotApproved));
    assert_eq!(w.balance(), 1_000 * USDC);
}

#[test]
fn huge_policy_values_cannot_overflow_into_success() {
    let w = World::new();
    let max = i128::MAX;
    w.set_policy(Policy { per_transfer: max, per_day: max, max_exposure: max, max_fee: USDC });
    assert_eq!(w.send(100 * USDC), Ok(()));
    let amount = max - max % 10;
    w.auth(&w.agent, "bridge", w.bridge_args(amount, &w.base_wallet, FEE));
    assert!(w.client().try_bridge(&amount, &BASE, &w.base_wallet, &FEE, &w.reason()).is_err());
    assert_eq!(w.balance(), 900 * USDC);
}

#[test]
fn a_failed_burn_rolls_back_the_counters() {
    let w = World::new();
    // The mock refuses a fee this low, as Circle would.
    w.auth(&w.agent, "bridge", w.bridge_args(USDC, &w.base_wallet, 0));
    assert!(w.client().try_bridge(&USDC, &BASE, &w.base_wallet, &0, &w.reason()).is_err());
    assert_eq!(w.client().status().usage.exposure, 0);
    assert_eq!(w.balance(), 1_000 * USDC);
}

// ---------- freeze ----------

#[test]
fn freeze_stops_bridging_but_not_owner_withdrawals() {
    let w = World::new();
    w.auth(&w.owner, "set_frozen", (true,).into_val(&w.env));
    w.client().set_frozen(&true);
    assert_eq!(w.send(USDC), Err(Error::Frozen));
    assert_eq!(w.send_to(&w.owner, USDC, &w.base_wallet, FEE), Err(Error::Frozen));

    let safe = Address::generate(&w.env);
    let args = (w.id.clone(), safe.clone(), 1_000 * USDC).into_val(&w.env);
    w.auth_on(&w.owner, &w.usdc, "transfer", args);
    TokenClient::new(&w.env, &w.usdc).transfer(&w.id, &safe, &(1_000 * USDC));
    assert_eq!(w.balance(), 0);
}

// ---------- what each key may do ----------

#[test]
fn agent_cannot_touch_settings_or_funds() {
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
    w.env.set_auths(&[]);
    let c = w.client();
    assert!(c.try_bridge(&USDC, &BASE, &w.base_wallet, &FEE, &w.reason()).is_err());
    assert!(c.try_set_policy(&POLICY).is_err());
    assert!(c.try_set_frozen(&true).is_err());
    assert!(c.try_record_return(&1).is_err());
    assert!(c.try_set_agent(&Key::new(9).hash(&w.env)).is_err());
    assert!(c.try_set_destination(&BASE, &w.base_wallet, &true).is_err());
}

// ---------- signatures ----------

/// Calls `__check_auth` directly so the exact error is visible.
fn check(w: &World, payload: [u8; 32], signature: Signature, contexts: Vec<Context>) -> bool {
    w.env
        .try_invoke_contract_check_auth::<Error>(
            &w.id,
            &BytesN::from_array(&w.env, &payload),
            signature.into_val(&w.env),
            &contexts,
        )
        .is_ok()
}

fn bridge_context(w: &World, contract: &Address) -> Context {
    Context::Contract(soroban_sdk::auth::ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(&w.env, "bridge"),
        args: vec![&w.env],
    })
}

#[test]
fn forged_and_altered_signatures_fail() {
    let w = World::new();
    let payload = [7u8; 32];
    let contexts = || vec![&w.env, bridge_context(&w, &w.id)];
    let message = w.message(&payload, &w.id);
    let good = w.signature(&w.agent, &message, AUTH_CONTEXT);
    assert!(check(&w, payload, good.clone(), contexts()));

    for i in [0u32, 47, 48, 1_600, 3_247, 3_308] {
        let mut bad = good.clone();
        bad.signature.set(i, bad.signature.get(i).unwrap() ^ 1);
        assert!(!check(&w, payload, bad, contexts()), "flipped signature byte {i}");
    }
    assert!(!check(&w, [8; 32], good.clone(), contexts()), "different payload");
    let wrong_context = w.signature(&w.agent, &message, b"");
    assert!(!check(&w, payload, wrong_context, contexts()), "wrong context string");
    let stranger = w.signature(&Key::new(9), &message, AUTH_CONTEXT);
    assert!(!check(&w, payload, stranger, contexts()), "unknown key");
    // The owner's public key with somebody else's signature.
    let mut mixed = w.signature(&w.owner, &message, AUTH_CONTEXT);
    mixed.signature = good.signature.clone();
    assert!(!check(&w, payload, mixed, contexts()), "borrowed public key");
}

#[test]
fn a_signature_for_another_treasury_fails() {
    let w = World::new();
    let other = Address::generate(&w.env);
    let args = w.bridge_args(USDC, &w.base_wallet, FEE);
    w.env.set_auths(&[w.entry(&w.agent, &w.id, "bridge", args, &other)]);
    assert!(w.client().try_bridge(&USDC, &BASE, &w.base_wallet, &FEE, &w.reason()).is_err());
}

#[test]
fn a_signature_works_once() {
    let w = World::new();
    let args = w.bridge_args(USDC, &w.base_wallet, FEE);
    let entry = w.entry(&w.agent, &w.id, "bridge", args, &w.id);
    let go = || {
        w.env.set_auths(core::slice::from_ref(&entry));
        w.client().try_bridge(&USDC, &BASE, &w.base_wallet, &FEE, &w.reason()).is_ok()
    };
    assert!(go());
    assert!(!go(), "replay");
}

#[test]
fn changing_the_signed_arguments_fails() {
    let w = World::new();
    w.auth(&w.agent, "bridge", w.bridge_args(USDC, &w.base_wallet, FEE));
    let more = 2 * USDC;
    assert!(w.client().try_bridge(&more, &BASE, &w.base_wallet, &FEE, &w.reason()).is_err());
}

#[test]
fn agent_cannot_hide_another_call_next_to_a_bridge() {
    let w = World::new();
    let payload = [7u8; 32];
    let message = w.message(&payload, &w.id);
    let signed = |k: &Key| w.signature(k, &message, AUTH_CONTEXT);
    let mixed = vec![&w.env, bridge_context(&w, &w.id), bridge_context(&w, &w.usdc)];
    assert!(!check(&w, payload, signed(&w.agent), mixed.clone()));
    assert!(check(&w, payload, signed(&w.owner), mixed));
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

    w.auth(&w.agent, "bridge", w.bridge_args(USDC, &w.base_wallet, FEE));
    assert!(w.client().try_bridge(&USDC, &BASE, &w.base_wallet, &FEE, &w.reason()).is_err());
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
    assert_eq!(w.client().status().owner, new.hash(env));
    w.auth(&w.owner, "set_frozen", (true,).into_val(env));
    assert!(w.client().try_set_frozen(&true).is_err(), "old owner still works");
}

// ---------- setup ----------

#[test]
fn constructor_rejects_unsafe_settings() {
    let w = World::new();
    let deploy = |owner: &Key, agent: &Key, policy: Policy| {
        let args = (
            owner.hash(&w.env),
            agent.hash(&w.env),
            w.usdc.clone(),
            w.bridge.address.clone(),
            policy,
        );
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
    let ttl = w.env.as_contract(&w.id, || w.env.storage().instance().get_ttl());
    assert_eq!(ttl, TTL_EXTEND_TO);
}

// ---------- Circle's real contracts ----------

/// Runs against the code and state Circle has deployed on Stellar testnet.
#[test]
#[ignore = "first run: node scripts/fetch-circle-fork.ts"]
fn bridges_through_circles_real_contract() {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../.local/circle-fork.json");
    let env = Env::from_ledger_snapshot_file(file);
    let at = |id| Address::from_str(&env, id);
    let usdc = at("CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA");
    let messenger = at("CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP");
    let w = World::on(env.clone(), usdc, messenger.clone());

    assert_eq!(w.send_to(&w.agent, 25 * USDC, &w.base_wallet, USDC / 2), Ok(()));
    let burned = std::format!("{:?}", env.events().all().filter_by_contract(&messenger).events());
    assert_eq!(w.balance(), 975 * USDC);
    // Circle's own event: who sent, who receives, and 6-decimal amounts.
    std::println!("{burned}");
    for part in ["deposit_for_burn", &"ba".repeat(32), "I128(Int128Parts { hi: 0, lo: 25000000 })"]
    {
        assert!(burned.to_lowercase().contains(&part.to_lowercase()), "missing {part}");
    }
}
