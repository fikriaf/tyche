//! The part of the soroban-sdk API that the treasury uses, over a small modelled
//! host, so Kani can run the contract's unmodified source.
//!
//! Assumed of the real host, and not proven here:
//! * instance storage returns what was last written; a persistent entry exists
//!   until it is removed (no expiry);
//! * `require_auth`, `ml_dsa_65_verify`, the token and the messenger either
//!   return or abort the whole transaction, which undoes every write;
//! * the messenger does not call back into the treasury (Soroban forbids it).
#![allow(static_mut_refs)]
pub use stub_macros::*;

pub mod model {
    use super::*;

    pub const WORDS: usize = 5;

    #[derive(Copy, Clone, PartialEq, Eq)]
    pub struct Cursor {
        pub words: [u128; WORDS],
        at: usize,
    }
    impl Cursor {
        pub fn new() -> Self {
            Cursor { words: [0; WORDS], at: 0 }
        }
        pub fn over(words: [u128; WORDS]) -> Self {
            Cursor { words, at: 0 }
        }
        fn push(&mut self, w: u128) {
            self.words[self.at] = w;
            self.at += 1;
        }
        fn pull(&mut self) -> u128 {
            self.at += 1;
            self.words[self.at - 1]
        }
    }

    /// Lossless conversion to storage words.
    pub trait Words: Sized {
        fn put(&self, to: &mut Cursor);
        fn take(from: &mut Cursor) -> Self;
    }
    macro_rules! int_words { ($($t:ty)*) => { $(impl Words for $t {
        fn put(&self, to: &mut Cursor) { to.push(*self as u128) }
        fn take(from: &mut Cursor) -> Self { from.pull() as $t }
    })* } }
    int_words!(i128 u64 u32);
    impl Words for bool {
        fn put(&self, to: &mut Cursor) {
            to.push(*self as u128)
        }
        fn take(from: &mut Cursor) -> Self {
            from.pull() != 0
        }
    }
    impl<const N: usize> Words for BytesN<N> {
        fn put(&self, to: &mut Cursor) {
            to.push(self.0[0]);
            to.push(self.0[1]);
        }
        fn take(from: &mut Cursor) -> Self {
            BytesN([from.pull(), from.pull()])
        }
    }
    impl Words for Address {
        fn put(&self, to: &mut Cursor) {
            to.push(self.0)
        }
        fn take(from: &mut Cursor) -> Self {
            Address(from.pull())
        }
    }
    impl Words for Symbol {
        fn put(&self, to: &mut Cursor) {
            to.push(self.0)
        }
        fn take(from: &mut Cursor) -> Self {
            Symbol(from.pull())
        }
    }

    pub enum Key {
        Slot(usize),
        Map([u128; WORDS]),
    }
    pub trait StorageKey {
        fn key(&self) -> Key;
    }

    #[derive(Copy, Clone, PartialEq, Eq)]
    pub struct Burn {
        pub messenger: u128,
        pub caller: u128,
        pub amount: i128,
        pub domain: u32,
        pub recipient: [u128; 2],
        pub token: u128,
        pub max_fee: i128,
    }

    #[derive(Copy, Clone, PartialEq, Eq)]
    pub struct Approval {
        pub token: u128,
        pub from: u128,
        pub spender: u128,
        pub amount: i128,
        pub until: u32,
    }

    #[derive(Copy, Clone, PartialEq, Eq)]
    pub struct Payment {
        pub token: u128,
        pub from: u128,
        pub to: u128,
        pub amount: i128,
    }

    pub struct Host {
        pub me: u128,
        pub timestamp: u64,
        pub sequence: u32,
        pub slots: [Option<[u128; WORDS]>; 7],
        /// Two arbitrary destinations stand for all of them.
        pub entries: [([u128; WORDS], bool); 2],
        /// The outcome of each host check, chosen by the harness.
        pub auth_ok: bool,
        pub signature_ok: bool,
        pub external_ok: bool,
        /// SHA-256 of whatever is hashed in this call (one key per call).
        pub hash: [u128; 2],
        pub expect_trap: bool,
        pub burns: u32,
        pub burn: Option<Burn>,
        pub approvals: u32,
        pub approval: Option<Approval>,
        /// What the token says the treasury has, and what the messenger may take.
        pub balance: i128,
        pub allowance: i128,
        pub payments: u32,
        pub payment: Option<Payment>,
        pub events: u32,
    }

    static mut HOST: Host = Host {
        me: 0,
        timestamp: 0,
        sequence: 0,
        slots: [None; 7],
        entries: [([0; WORDS], false); 2],
        auth_ok: false,
        signature_ok: false,
        external_ok: false,
        hash: [0; 2],
        expect_trap: false,
        burns: 0,
        burn: None,
        approvals: 0,
        approval: None,
        balance: 0,
        allowance: 0,
        payments: 0,
        payment: None,
        events: 0,
    };

    pub fn host() -> &'static mut Host {
        unsafe { &mut HOST }
    }

    /// The transaction aborts. Kani proves that it was expected, then drops the path.
    pub fn trap() -> ! {
        #[cfg(kani)]
        {
            kani::assert(host().expect_trap, "the host aborts only when the model does");
            kani::assume(false);
        }
        panic!("trap")
    }

    pub fn entry(key: &[u128; WORDS]) -> &'static mut bool {
        let h = host();
        if h.entries[0].0 == *key {
            &mut h.entries[0].1
        } else {
            assert!(h.entries[1].0 == *key, "the harness tracks this destination");
            &mut h.entries[1].1
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn burn(
        messenger: &Address,
        caller: &Address,
        amount: i128,
        domain: u32,
        recipient: &BytesN<32>,
        token: &Address,
        max_fee: i128,
    ) {
        let h = host();
        if !h.external_ok {
            trap();
        }
        h.burns += 1;
        h.burn = Some(Burn {
            messenger: messenger.0,
            caller: caller.0,
            amount,
            domain,
            recipient: recipient.0,
            token: token.0,
            max_fee,
        });
    }
}
use model::{host, trap, Cursor, Key, StorageKey, Words};

pub struct Val;
pub trait TryFromVal<E, V>: Sized {
    fn load(words: [u128; model::WORDS]) -> Self;
}
impl<T: Words> TryFromVal<Env, Val> for T {
    fn load(words: [u128; model::WORDS]) -> Self {
        T::take(&mut Cursor::over(words))
    }
}

/// Up to 32 bytes exactly. Longer values (keys, signatures) are only ever passed
/// to the host, so 256 bits are enough to tell them apart.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct BytesN<const N: usize>(pub [u128; 2]);
impl<const N: usize> BytesN<N> {
    pub fn from_array(_env: &Env, from: &[u8; N]) -> Self {
        let mut words = [0; 2];
        for (i, b) in from.iter().take(32).enumerate() {
            words[i / 16] = words[i / 16] << 8 | *b as u128;
        }
        BytesN(words)
    }
}
impl<const N: usize> AsRef<Bytes> for BytesN<N> {
    fn as_ref(&self) -> &Bytes {
        &Bytes
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Symbol(pub u128);

/// Contents are only passed to the signature check, which is outside the proof.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bytes;
impl Bytes {
    pub fn from_slice(_env: &Env, _from: &[u8]) -> Self {
        Bytes
    }
    pub fn from_array<const N: usize>(_env: &Env, _from: &[u8; N]) -> Self {
        Bytes
    }
    pub fn append(&mut self, _more: &Bytes) {}
}

pub struct Vec<T>(core::marker::PhantomData<T>);

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Address(pub u128);
impl Address {
    pub fn require_auth(&self) {
        assert!(self.0 == host().me, "the treasury only asks for its own authorization");
        if !host().auth_ok {
            trap();
        }
    }
}

#[derive(Clone)]
pub struct Env;
impl Env {
    pub fn storage(&self) -> Storage {
        Storage
    }
    pub fn ledger(&self) -> Ledger {
        Ledger
    }
    pub fn crypto(&self) -> Crypto {
        Crypto
    }
    pub fn current_contract_address(&self) -> Address {
        Address(host().me)
    }
}

pub struct Ledger;
impl Ledger {
    pub fn timestamp(&self) -> u64 {
        host().timestamp
    }
    pub fn sequence(&self) -> u32 {
        host().sequence
    }
}

pub struct Crypto;
impl Crypto {
    pub fn sha256(&self, _of: &Bytes) -> crypto::Hash<32> {
        crypto::Hash(host().hash)
    }
    pub fn ml_dsa_65_verify(
        &self,
        _public_key: &BytesN<1952>,
        _message: &Bytes,
        _signature: &BytesN<3309>,
        _context: &Bytes,
    ) {
        if !host().signature_ok {
            trap();
        }
    }
}

pub struct Storage;
impl Storage {
    pub fn instance(&self) -> Instance {
        Instance
    }
    pub fn persistent(&self) -> Persistent {
        Persistent
    }
}

pub struct Instance;
impl Instance {
    fn slot(key: &impl StorageKey) -> &'static mut Option<[u128; model::WORDS]> {
        match key.key() {
            Key::Slot(i) => &mut host().slots[i],
            Key::Map(_) => panic!("instance keys are plain"),
        }
    }
    pub fn get<K: StorageKey, V: TryFromVal<Env, Val>>(&self, key: &K) -> Option<V> {
        Self::slot(key).map(V::load)
    }
    pub fn set<K: StorageKey, V: Words>(&self, key: &K, value: &V) {
        let mut to = Cursor::new();
        value.put(&mut to);
        *Self::slot(key) = Some(to.words);
    }
    pub fn extend_ttl(&self, _threshold: u32, _to: u32) {}
}

pub struct Persistent;
impl Persistent {
    fn entry(key: &impl StorageKey) -> &'static mut bool {
        match key.key() {
            Key::Map(words) => model::entry(&words),
            Key::Slot(_) => panic!("persistent keys carry a destination"),
        }
    }
    pub fn has<K: StorageKey>(&self, key: &K) -> bool {
        *Self::entry(key)
    }
    pub fn set<K: StorageKey>(&self, key: &K, value: &bool) {
        assert!(*value);
        *Self::entry(key) = true;
    }
    pub fn remove<K: StorageKey>(&self, key: &K) {
        *Self::entry(key) = false;
    }
    /// The real host aborts when the entry is missing.
    pub fn extend_ttl<K: StorageKey>(&self, key: &K, _threshold: u32, _to: u32) {
        if !*Self::entry(key) {
            trap();
        }
    }
}

pub mod crypto {
    pub struct Hash<const N: usize>(pub [u128; 2]);
    impl<const N: usize> From<Hash<N>> for super::BytesN<N> {
        fn from(h: Hash<N>) -> Self {
            super::BytesN(h.0)
        }
    }
    impl<const N: usize> From<Hash<N>> for super::Bytes {
        fn from(_: Hash<N>) -> Self {
            super::Bytes
        }
    }
}

pub mod xdr {
    pub trait ToXdr {
        fn to_xdr(self, env: &super::Env) -> super::Bytes;
    }
    impl<T> ToXdr for T {
        fn to_xdr(self, _env: &super::Env) -> super::Bytes {
            super::Bytes
        }
    }
}

pub mod token {
    use super::*;
    // Positions in the contract's `DataKey`. Only what is asked of these two is modelled.
    const USDC: usize = 2;
    const MESSENGER: usize = 3;
    fn stored(slot: usize) -> u128 {
        host().slots[slot].unwrap()[0]
    }
    pub struct TokenClient(Address);
    impl TokenClient {
        pub fn new(_env: &Env, at: &Address) -> Self {
            TokenClient(*at)
        }
        pub fn balance(&self, of: &Address) -> i128 {
            assert!(of.0 == host().me && self.0 .0 == stored(USDC));
            host().balance
        }
        pub fn allowance(&self, from: &Address, spender: &Address) -> i128 {
            assert!(from.0 == host().me && self.0 .0 == stored(USDC) && spender.0 == stored(MESSENGER));
            host().allowance
        }
        pub fn transfer(&self, from: &Address, to: &Address, amount: &i128) {
            let h = host();
            if !h.external_ok {
                trap();
            }
            h.payments += 1;
            h.payment = Some(model::Payment {
                token: self.0 .0,
                from: from.0,
                to: to.0,
                amount: *amount,
            });
        }
        pub fn approve(&self, from: &Address, spender: &Address, amount: &i128, until: &u32) {
            let h = host();
            h.approvals += 1;
            h.approval = Some(model::Approval {
                token: self.0 .0,
                from: from.0,
                spender: spender.0,
                amount: *amount,
                until: *until,
            });
        }
    }
}

pub mod auth {
    use super::*;
    pub struct Context;
    #[allow(non_snake_case)]
    pub trait CustomAccountInterface {
        type Signature;
        type Error;
        fn __check_auth(
            env: Env,
            signature_payload: crypto::Hash<32>,
            signatures: Self::Signature,
            auth_contexts: Vec<Context>,
        ) -> Result<(), Self::Error>;
    }
}
