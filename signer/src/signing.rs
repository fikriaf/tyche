//! What the owner sees and what the owner signs, both taken from the same bytes.
//! Must match smart-contract/treasury, smart-contract/purse and backend/src/treasury.ts.
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use sha2::{Digest, Sha256};
use sha3::Keccak256;
use stellar_xdr::{
    HashIdPreimage, HashIdPreimageSorobanAuthorizationWithAddress, InvokeContractArgs, Limits,
    ReadXdr, ScAddress, ScBytes, ScMap, ScSymbol, ScVal, SorobanAddressCredentials,
    SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
    SorobanCredentials, VecM, WriteXdr,
};
use std::sync::LazyLock;

/// How long a signature stays valid: about five minutes.
pub const VALID_LEDGERS: u32 = 60;
const AUTH_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/auth";
const SIGN_IN_CONTEXT: &[u8] = b"quantum-safe-treasury-v1/sign-in";
/// Circle's number for each chain, and its name here. Must match backend/src/chains.ts.
const EVM_CHAINS: [(u32, &str); 7] = [
    (0, "Ethereum"), (1, "Avalanche"), (2, "Optimism"), (3, "Arbitrum"), (6, "Base"), (7, "Polygon"), (26, "Arc"),
];
const SOLANA: u32 = 5;

/// The owner's ML-DSA-65 key.
pub struct Key {
    /// The 32-byte seed in hex: all there is to back up.
    pub code: String,
    key: ExpandedSigningKey<MlDsa65>,
}

impl Key {
    pub fn random() -> Result<Self, String> {
        let mut seed = [0; 32];
        getrandom::fill(&mut seed).map_err(|e| e.to_string())?;
        Self::from_code(&hex::encode(seed))
    }

    /// Takes a recovery code, or the whole backup file the web page makes.
    pub fn from_code(text: &str) -> Result<Self, String> {
        let file: Option<serde_json::Value> = serde_json::from_str(text).ok();
        let code = file.as_ref().and_then(|f| f["ownerSeed"].as_str()).unwrap_or(text);
        let code: String = code.split_whitespace().collect::<String>().to_lowercase();
        let mut seed = [0; 32];
        hex::decode_to_slice(&code, &mut seed)
            .map_err(|_| "This is not a recovery code. It has 64 characters, 0-9 and a-f.")?;
        Ok(Key { code, key: ExpandedSigningKey::from_seed(&seed.into()) })
    }

    pub fn public(&self) -> Vec<u8> {
        self.key.verifying_key().encode().to_vec()
    }

    /// How the treasury knows this key.
    pub fn hash(&self) -> String {
        hex::encode(Sha256::digest(self.public()))
    }

    /// Opens a session on the server at `host`. It names the server, so that no other one can use it, and its
    /// context is its own, so that it can't move money.
    pub fn sign_in(&self, host: &str, challenge: &str) -> Result<String, String> {
        let message = format!("{host}\n{challenge}");
        let signature = self.key.sign_deterministic(message.as_bytes(), SIGN_IN_CONTEXT);
        Ok(hex::encode(signature.map_err(|e| e.to_string())?.encode()))
    }

    /// Signs `call` as the treasury account: the payload hash, then the treasury's address.
    pub fn sign(
        &self,
        call: &InvokeContractArgs,
        treasury: &ScAddress,
        passphrase: &str,
        ledger: u32,
    ) -> Result<String, String> {
        let mut nonce = [0; 8];
        getrandom::fill(&mut nonce).map_err(|e| e.to_string())?;
        let mut credentials = SorobanAddressCredentials {
            address: treasury.clone(),
            nonce: i64::from_be_bytes(nonce),
            signature_expiration_ledger: ledger.saturating_add(VALID_LEDGERS),
            signature: ScVal::Void,
        };
        let root_invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(call.clone()),
            sub_invocations: VecM::default(),
        };
        let mut message = Sha256::digest(xdr(&payload(&credentials, &root_invocation, passphrase))?).to_vec();
        message.extend(xdr(&ScVal::Address(treasury.clone()))?);
        let signature = self.key.sign_deterministic(&message, AUTH_CONTEXT).map_err(|e| e.to_string())?;
        let map = ScMap::sorted_from_pairs([
            (symbol("public_key"), bytes(self.public())?),
            (symbol("signature"), bytes(signature.encode().to_vec())?),
        ].into_iter());
        credentials.signature = ScVal::Map(Some(map.map_err(|e| e.to_string())?));
        SorobanAuthorizationEntry { credentials: SorobanCredentials::AddressV2(credentials), root_invocation }
            .to_xdr_base64(Limits::none())
            .map_err(|e| e.to_string())
    }
}

/// What the network hashes and hands to the treasury's `__check_auth`.
fn payload(
    credentials: &SorobanAddressCredentials,
    invocation: &SorobanAuthorizedInvocation,
    passphrase: &str,
) -> HashIdPreimage {
    let network_id: [u8; 32] = Sha256::digest(passphrase).into();
    HashIdPreimage::SorobanAuthorizationWithAddress(HashIdPreimageSorobanAuthorizationWithAddress {
        network_id: network_id.into(),
        nonce: credentials.nonce,
        signature_expiration_ledger: credentials.signature_expiration_ledger,
        address: credentials.address.clone(),
        invocation: invocation.clone(),
    })
}

/// The one request that this app makes by itself.
pub fn freeze(treasury: &ScAddress) -> Result<String, String> {
    let args = vec![ScVal::Bool(true)].try_into().map_err(|_| "too long")?;
    let function_name = ScSymbol("set_frozen".try_into().expect("a short name"));
    let call = InvokeContractArgs { contract_address: treasury.clone(), function_name, args };
    call.to_xdr_base64(Limits::none()).map_err(|e| e.to_string())
}

fn xdr(value: &impl WriteXdr) -> Result<Vec<u8>, String> {
    value.to_xdr(Limits::none()).map_err(|e| e.to_string())
}
fn bytes(value: Vec<u8>) -> Result<ScVal, String> {
    Ok(ScVal::Bytes(ScBytes(value.try_into().map_err(|_| "too long")?)))
}
fn symbol(name: &str) -> ScVal {
    ScVal::Symbol(ScSymbol(name.try_into().expect("a short name")))
}

/// Calls arrive from the server, so nothing in them is trusted.
pub fn parse(call: &str) -> Result<InvokeContractArgs, String> {
    let limits = Limits { depth: 16, len: 4_096 };
    InvokeContractArgs::from_xdr_base64(call, limits).map_err(|_| "This request is damaged.".into())
}

const NOWHERE: &str = "This sends the money to the treasury itself, so nothing would move.";
const LOST: &str = "This sends the money to the USDC contract, where it would be lost.";

/// What signing `call` does. Fails unless the text tells the whole truth about it.
pub fn describe(call: &InvokeContractArgs, treasury: &ScAddress, usdc: &ScAddress) -> Result<String, String> {
    let name = call.function_name.to_string();
    let unknown = || format!("This app does not sign this \"{name}\" request.");
    if call.contract_address == *usdc && usdc != treasury {
        let ("transfer", [ScVal::Address(from), ScVal::Address(to), amount]) = (&*name, &call.args[..]) else {
            return Err(unknown());
        };
        if from != treasury {
            return Err("This request moves money that is not the treasury's.".into());
        }
        if to == treasury {
            return Err(NOWHERE.into());
        }
        if to == usdc {
            return Err(LOST.into());
        }
        return Ok(format!("Send {} USDC from the treasury to {to}. This can't be undone.", usd(amount)?));
    }
    if call.contract_address != *treasury {
        return describe_purse(call).unwrap_or(Err("This request is for a contract that is not your treasury.".into()));
    }
    match (&*name, &call.args[..]) {
        ("set_policy", [ScVal::Map(Some(map))]) => {
            let [outside, fee, day, transfer] = &map.0[..] else { return Err(unknown()) };
            let names = ["max_exposure", "max_fee", "per_day", "per_transfer"].map(symbol);
            if [outside, fee, day, transfer].map(|e| e.key.clone()) != names {
                return Err(unknown());
            }
            Ok(format!(
                "Set the limits to {} USDC per transfer, {} USDC per day and {} USDC outside at once, \
                 with a bridge fee of up to {} USDC.",
                usd(&transfer.val)?, usd(&day.val)?, usd(&outside.val)?, usd(&fee.val)?
            ))
        }
        ("set_destination", [ScVal::U32(domain), ScVal::Bytes(account), ScVal::Bool(approved)]) => {
            let account: &[u8; 32] = account.as_slice().try_into().map_err(|_| unknown())?;
            let (zeros, wallet) = account.split_at(12);
            // An EVM address starts with 12 empty bytes here. No real Solana account does.
            let is_evm = zeros == [0; 12];
            let place = match EVM_CHAINS.iter().find(|(number, _)| number == domain) {
                Some((_, name)) if is_evm => format!("{} on {name}", checksummed(wallet)),
                None if *domain == SOLANA && !is_evm => format!("the USDC token account {} on Solana", base58(account)),
                None if *domain != SOLANA => return Err(format!("This app does not know chain number {domain}.")),
                _ => return Err("This address is not in the format of its chain.".into()),
            };
            Ok(if *approved {
                format!("Let the agent send money to {place}.")
            } else {
                format!("Stop the agent from sending money to {place}.")
            })
        }
        ("set_frozen", [ScVal::Bool(true)]) => Ok("Freeze transfers.".into()),
        ("set_frozen", [ScVal::Bool(false)]) => {
            Ok("Unfreeze transfers. If someone may have the agent's key, change that key first.".into())
        }
        ("set_agent", [ScVal::Bytes(agent)]) if agent.len() == 32 => {
            Ok(format!("Give the agent a new key, {}. Its old key stops working.", hex::encode(agent.as_slice())))
        }
        ("withdraw_all", [ScVal::Address(to)]) if to == treasury => Err(NOWHERE.into()),
        ("withdraw_all", [ScVal::Address(to)]) if to == usdc => Err(LOST.into()),
        ("withdraw_all", [ScVal::Address(to)]) => {
            Ok(format!("Send all the USDC in the treasury to {to}. This can't be undone."))
        }
        ("record_return", [total]) => Ok(format!(
            "Save {} USDC as the total that came back, was spent or went to fees. \
             You can raise it later, but not lower it.",
            usd(total)?
        )),
        _ => Err(unknown()),
    }
}

/// An order for the agent's purse, or None. This app can't know which contract is the purse, so the text names it. An
/// order signed for a false one does nothing to the treasury: it allows no transfer, and no other call below it.
fn describe_purse(call: &InvokeContractArgs) -> Option<Result<String, String>> {
    let purse = &call.contract_address;
    match (&*call.function_name.to_string(), &call.args[..]) {
        ("set_limits", [ScVal::Map(Some(map))]) => {
            let [day, payment] = &map.0[..] else { return None };
            if [&day.key, &payment.key] != ["per_day", "per_payment"].map(symbol).each_ref() {
                return None;
            }
            Some(usd(&payment.val).and_then(|payment| {
                let day = usd(&day.val)?;
                Ok(format!("Let the agent pay up to {payment} USDC at once and {day} USDC per day from the purse {purse}."))
            }))
        }
        ("set_payee", [ScVal::Address(payee), ScVal::Bool(true)]) => {
            Some(Ok(format!("Let the agent pay {payee} from the purse {purse}.")))
        }
        ("set_payee", [ScVal::Address(payee), ScVal::Bool(false)]) => {
            Some(Ok(format!("Stop the agent from paying {payee} from the purse {purse}.")))
        }
        ("take_back", []) => Some(Ok(format!("Move all the USDC in the purse {purse} back to the treasury."))),
        _ => None,
    }
}

/// Where `call` lets money go, as the text shows it. None for Solana: there the text has the token account, which the
/// owner has never seen before.
pub fn receiver(call: &InvokeContractArgs) -> Option<String> {
    match (&*call.function_name.to_string(), &call.args[..]) {
        ("transfer", [_, ScVal::Address(to), _])
        | ("withdraw_all", [ScVal::Address(to)])
        | ("set_payee", [ScVal::Address(to), ScVal::Bool(true)]) => Some(to.to_string()),
        ("set_destination", [ScVal::U32(domain), ScVal::Bytes(account), ScVal::Bool(true)]) if *domain != SOLANA => {
            account.get(12..).map(checksummed)
        }
        _ => None,
    }
}
const GAP: usize = 8;
/// Which characters of `receiver` the text leaves out: two groups of four, in another place for each request. Nobody
/// outside this app can foresee the place, so an address that only begins or ends like the right one doesn't help.
fn gap(call: &str, receiver: &str) -> std::ops::Range<usize> {
    static SECRET: LazyLock<String> = LazyLock::new(|| Key::random().expect("the system has random numbers").code);
    let number = Keccak256::digest(format!("{} {call}", *SECRET));
    let start = 4 * (1 + usize::from(number[0]) % ((receiver.len() - GAP) / 4));
    start..start + GAP
}
/// The text with the gap in it, so that nobody can sign without having the address from somewhere else.
pub fn covered(text: &str, call: &str, receiver: &str) -> String {
    let mut shown = receiver.to_string();
    shown.replace_range(gap(call, receiver), &"\u{2022}".repeat(GAP));
    text.replace(receiver, &shown)
}
/// Whether `typed` fills the gap, or is the whole address. Upper and lower case count the same, because not every
/// wallet writes an EVM address with its checksum.
pub fn fills(call: &str, receiver: &str, typed: &str) -> bool {
    let typed: String = typed.split_whitespace().collect();
    typed.eq_ignore_ascii_case(&receiver[gap(call, receiver)]) || typed.eq_ignore_ascii_case(receiver)
}

/// Every digit of an amount in Stellar's 7-decimal units.
fn usd(amount: &ScVal) -> Result<String, String> {
    let units: i128 = amount.clone().try_into().map_err(|_| "This request has an amount that is not a number.")?;
    if units < 0 {
        return Err("This request has an amount below zero.".into());
    }
    let digits = format!("{}.{:07}", units / 10_000_000, units % 10_000_000);
    Ok(digits.trim_end_matches('0').trim_end_matches('.').into())
}

/// EIP-55: upper and lower case letters in an EVM address are a checksum.
fn checksummed(wallet: &[u8]) -> String {
    let address = hex::encode(wallet);
    let sum = hex::encode(Keccak256::digest(&address));
    let letters = address.chars().zip(sum.chars());
    format!("0x{}", letters.map(|(c, s)| if s > '7' { c.to_ascii_uppercase() } else { c }).collect::<String>())
}

/// How Solana writes an address. Every zero byte in front is a 1.
fn base58(account: &[u8; 32]) -> String {
    let mut digits: Vec<u8> = Vec::new();
    for byte in account {
        let mut carry = u32::from(*byte);
        for digit in &mut digits {
            carry += u32::from(*digit) << 8;
            *digit = (carry % 58) as u8;
            carry /= 58;
        }
        while carry > 0 {
            digits.push((carry % 58) as u8);
            carry /= 58;
        }
    }
    digits.extend(account.iter().take_while(|byte| **byte == 0).map(|_| 0));
    let letters = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    digits.iter().rev().map(|digit| char::from(letters[usize::from(*digit)])).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TREASURY: &str = "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP";
    const USDC: &str = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

    fn calls() -> Vec<(InvokeContractArgs, String)> {
        let all: Vec<(String, String)> = serde_json::from_str(include_str!("calls.json")).unwrap();
        all.into_iter().map(|(call, text)| (parse(&call).unwrap(), text)).collect()
    }
    fn read(call: &InvokeContractArgs) -> Result<String, String> {
        describe(call, &TREASURY.parse().unwrap(), &USDC.parse().unwrap())
    }

    #[test]
    fn says_the_same_as_the_page() {
        for (call, text) in calls() {
            assert_eq!(read(&call), Ok(text));
        }
    }

    #[test]
    fn money_goes_only_where_the_owner_knows_the_address() {
        let mut places = std::collections::HashSet::new();
        for (call, text) in calls() {
            let to = receiver(&call);
            // Taking a permission away sends nothing, and on Solana the text has an address the owner does not know.
            let says_where = ["Let the agent send money to 0x", "Send ", "Let the agent pay G", "Let the agent pay C"];
            assert_eq!(to.is_some(), says_where.iter().any(|s| text.starts_with(s)), "{text}");
            let Some(to) = to else { continue };
            for n in 0..200 {
                let call = format!("request {n}");
                let shown = covered(&text, &call, &to);
                assert!(text.contains(&to) && !shown.contains(&to) && shown.contains(&"\u{2022}".repeat(8)), "{shown}");
                let missing = &to[gap(&call, &to)];
                assert!(fills(&call, &to, missing) && fills(&call, &to, &format!(" {} ", missing.to_lowercase())));
                assert!(fills(&call, &to, &to), "the whole address, pasted");
                for wrong in ["", &missing[1..], &shown, "xxxxxxxx"] {
                    assert!(!fills(&call, &to, wrong), "{wrong}");
                }
                places.insert(gap(&call, &to).start);
            }
        }
        assert!(places.len() > 8, "always in the same place: {places:?}");
    }

    #[test]
    fn refuses_what_it_cannot_explain() {
        let all = calls();
        let refused = |n: usize, change: &dyn Fn(&mut InvokeContractArgs)| {
            let mut call = all[n].0.clone();
            change(&mut call);
            assert!(read(&call).is_err(), "signed {call:?}");
        };
        let arg = |call: &mut InvokeContractArgs, n: usize, value: ScVal| {
            let mut args = call.args.to_vec();
            args[n] = value;
            call.args = args.try_into().unwrap();
        };
        let other: ScAddress = USDC.parse().unwrap();
        // Another function, another contract, one argument more.
        refused(3, &|c| c.function_name = ScSymbol("set_owner".try_into().unwrap()));
        refused(3, &|c| c.contract_address = other.clone());
        refused(7, &|c| c.contract_address = TREASURY.parse().unwrap());
        refused(3, &|c| c.args = vec![ScVal::Bool(true), ScVal::Bool(true)].try_into().unwrap());
        // A chain without a name here, an address in another chain's format, or bytes that would not be shown.
        for chain in [4, 27, u32::MAX, SOLANA] {
            refused(1, &|c| arg(c, 0, ScVal::U32(chain)));
        }
        let solana = all.iter().position(|(_, text)| text.contains("on Solana")).unwrap();
        for (chain, _) in EVM_CHAINS {
            refused(solana, &|c| arg(c, 0, ScVal::U32(chain)));
        }
        refused(solana, &|c| arg(c, 1, ScVal::Bytes(ScBytes([7; 33].try_into().unwrap()))));
        refused(1, &|c| arg(c, 1, ScVal::Bytes(ScBytes([1; 32].try_into().unwrap()))));
        refused(1, &|c| arg(c, 1, ScVal::Bytes(ScBytes([0; 31].try_into().unwrap()))));
        refused(5, &|c| arg(c, 0, ScVal::Bytes(ScBytes([7; 31].try_into().unwrap()))));
        // Money that is not the treasury's, or less than nothing.
        refused(7, &|c| arg(c, 0, ScVal::Address(other.clone())));
        refused(7, &|c| arg(c, 2, ScVal::from(-1i128)));
        // Money that would not leave the treasury.
        let itself = ScVal::Address(TREASURY.parse().unwrap());
        refused(7, &|c| arg(c, 1, itself.clone()));
        refused(9, &|c| arg(c, 0, itself.clone()));
        // Money that nobody could ever get back.
        let coin = ScVal::Address(USDC.parse().unwrap());
        refused(7, &|c| arg(c, 1, coin.clone()));
        refused(9, &|c| arg(c, 0, coin.clone()));
        refused(9, &|c| c.contract_address = other.clone());
        refused(9, &|c| arg(c, 0, ScVal::Bool(true)));
        // The purse's orders sent to the treasury or USDC, the treasury's to the purse, and what the purse's owner can't order.
        let purse = all[18].0.contract_address.clone();
        for n in 18..22 {
            refused(n, &|c| c.contract_address = TREASURY.parse().unwrap());
            refused(n, &|c| c.contract_address = other.clone());
        }
        for n in [0, 1, 3, 5, 6, 7, 9] {
            refused(n, &|c| c.contract_address = purse.clone());
        }
        refused(21, &|c| c.function_name = ScSymbol("take_all".try_into().unwrap()));
        refused(21, &|c| c.args = vec![ScVal::Address(other.clone())].try_into().unwrap());
        refused(19, &|c| arg(c, 0, ScVal::Bool(true)));
        refused(19, &|c| arg(c, 1, ScVal::U32(1)));
        // The treasury's limits are not the purse's.
        refused(18, &|c| c.args = all[0].0.args.clone());
        refused(18, &|c| {
            let ScVal::Map(Some(map)) = &c.args[0] else { panic!() };
            let mut limits = map.0.to_vec();
            limits[1].val = ScVal::from(-1i128);
            arg(c, 0, ScVal::Map(Some(ScMap(limits.try_into().unwrap()))));
        });
        // Limits with a missing, an extra or a renamed entry.
        for name in ["per_day", "zzz"] {
            refused(0, &|c| {
                let ScVal::Map(Some(map)) = &c.args[0] else { panic!() };
                let mut all = map.0.to_vec();
                match name {
                    "per_day" => all.retain(|e| e.key != symbol(name)),
                    _ => all.push(stellar_xdr::ScMapEntry { key: symbol(name), val: ScVal::from(1i128) }),
                }
                arg(c, 0, ScVal::Map(Some(ScMap(all.try_into().unwrap()))));
            });
        }
    }

    #[test]
    fn signs_in_and_freezes_like_the_server_expects() {
        let key = Key::from_code(&"01".repeat(32)).unwrap();
        let signature = hex::decode(key.sign_in("127.0.0.1:4000", "abc").unwrap()).unwrap();
        // From signIn in backend/src/treasury.ts, without its extra randomness.
        let theirs = "de4de83dd663bea14710daae95e9f50968cf3392f6dcf98df9738c55eeb5adfb";
        assert_eq!(hex::encode(Sha256::digest(signature)), theirs);
        assert_eq!(parse(&freeze(&TREASURY.parse().unwrap()).unwrap()).unwrap(), calls()[3].0);
    }

    #[test]
    fn the_key_is_the_one_the_backup_gives() {
        let key = Key::from_code(&"01".repeat(32)).unwrap();
        assert_eq!(key.hash(), "83ee80fcbcaf4872ed023e55cb10d7a2b4f1336a182115ea9c000f7449a7a9b0");
        // The browser's backup file works as it is, and so do spaces from a paper copy.
        let file = format!(r#"{{"ownerSeed":"{}","treasury":"{TREASURY}"}}"#, "01".repeat(32));
        assert_eq!(Key::from_code(&file).unwrap().hash(), key.hash());
        assert_eq!(Key::from_code(&" 0101".repeat(16)).unwrap().hash(), key.hash());
        assert!(Key::from_code("01").is_err());
    }
}
