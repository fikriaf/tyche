//! Localnet stand-in for Circle's `TokenMessengerMinter` AND for the chain on
//! the other side. It burns USDC like the real contract, then keeps the balance
//! the recipient would hold there. Never deploy it where funds are real.
#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, token::TokenClient, Address, Bytes, BytesN, Env,
};

/// Flat fee taken from every mint, like Circle's forwarding fee: 0.02 USDC.
pub const FEE: i128 = 200_000;

#[contracttype]
enum DataKey {
    Minted(u32, BytesN<32>),
}

#[contract]
pub struct MockMessenger;

#[contractimpl]
impl MockMessenger {
    #[allow(clippy::too_many_arguments)]
    pub fn deposit_for_burn_with_hook(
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
    ) {
        caller.require_auth();
        assert!(max_fee >= FEE, "max_fee is below the forwarding fee");
        // What makes Circle deliver the money by itself, from finalized blocks.
        assert!(
            destination_caller == BytesN::from_array(&env, &[0; 32]),
            "only one caller may mint"
        );
        assert!(min_finality_threshold == 2000, "not a standard transfer");
        let mut hook = [0; 32];
        hook[..12].copy_from_slice(b"cctp-forward");
        assert!(hook_data == Bytes::from_array(&env, &hook), "no forwarding hook");
        let me = env.current_contract_address();
        let usdc = TokenClient::new(&env, &burn_token);
        usdc.transfer_from(&me, &caller, &me, &amount);
        usdc.burn(&me, &amount);
        Self::add(&env, destination_domain, mint_recipient, amount - FEE);
    }

    /// Balance the recipient would hold on the destination chain.
    pub fn minted(env: Env, domain: u32, recipient: BytesN<32>) -> i128 {
        let key = DataKey::Minted(domain, recipient);
        env.storage().persistent().get(&key).unwrap_or(0)
    }

    /// Pretend the recipient spent money on the destination chain.
    pub fn spend(env: Env, domain: u32, recipient: BytesN<32>, amount: i128) {
        assert!(amount > 0, "amount must be positive");
        assert!(Self::minted(env.clone(), domain, recipient.clone()) >= amount, "too much");
        Self::add(&env, domain, recipient, -amount);
    }

    fn add(env: &Env, domain: u32, recipient: BytesN<32>, delta: i128) {
        let balance = Self::minted(env.clone(), domain, recipient.clone()) + delta;
        let key = DataKey::Minted(domain, recipient);
        env.storage().persistent().set(&key, &balance);
    }
}
