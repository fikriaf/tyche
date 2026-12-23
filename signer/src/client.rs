//! Talks to the treasury server. The server is not trusted: it can hold back or
//! ask for things, but it can't get a signature for something the owner did not read.
use crate::signing::{Key, VALID_LEDGERS, describe, freeze, parse};
use reqwest::{Client, Url, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{sync::Mutex, time::Duration};
use stellar_xdr::ScAddress;

const TESTNET: &str = "Test SDF Network ; September 2015";
const TESTNET_RPC: &str = "https://soroban-testnet.stellar.org";
/// Circle's USDC on testnet.
const TESTNET_USDC: &str = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/// The one treasury this app signs for. Fixed when connecting.
#[derive(Clone, Serialize, Deserialize)]
pub struct Pairing {
    pub server: String,
    pub treasury: String,
    usdc: String,
    passphrase: String,
}

/// Sent before, and maybe still on its way. Sending it again can't do it twice, a new one could.
pub struct Sent {
    call: String,
    auth: String,
    until: u32,
}

#[derive(Deserialize)]
struct State {
    passphrase: String,
    ledger: u32,
    treasury: Option<String>,
    status: Option<Status>,
    request: Option<Request>,
}
#[derive(Deserialize)]
struct Status {
    owner: String,
    usdc: String,
}
#[derive(Deserialize)]
struct Request {
    call: String,
    answer: Option<String>,
}

/// The server that let us in, and its cookie. Kept together, so that no other server gets it.
static SESSION: Mutex<Option<(String, String)>> = Mutex::new(None);

/// What the server says to a key that is not its owner's.
const NOT_THE_OWNER: &str = "This key did not open the server.";

/// One question and its answer, with the first cookie that came along. `Err` holds the server's own reason.
async fn send(url: &str, body: Option<&Value>, cookie: Option<String>) -> Result<(Value, Option<String>), String> {
    let client = Client::builder().redirect(Policy::none()).timeout(Duration::from_secs(90)).build();
    let client = client.map_err(|e| e.to_string())?;
    let mut request = match body {
        Some(body) => client.post(url).json(body),
        None => client.get(url),
    };
    if let Some(cookie) = cookie {
        request = request.header("cookie", cookie);
    }
    let reply = request.send().await.map_err(|_| format!("Can't reach {url}."))?;
    let ok = reply.status().is_success();
    let cookie = reply.headers().get("set-cookie").and_then(|c| c.to_str().ok()?.split(';').next().map(String::from));
    let reply: Value = reply.json().await.map_err(|_| format!("{url} is not a treasury server."))?;
    if !ok {
        return Err(reply["error"].as_str().unwrap_or("The server refused.").into());
    }
    Ok((reply, cookie))
}

/// `way` is "key" or "sign-in", which takes a name and a password.
async fn sign_in(server: &str, way: &str, proof: Value) -> Result<(), String> {
    let (_, cookie) = send(&format!("{server}/api/account/{way}"), Some(&proof), None).await?;
    *SESSION.lock().map_err(|e| e.to_string())? = cookie.map(|c| (server.into(), c));
    Ok(())
}
async fn sign_in_with(server: &str, key: &Key) -> Result<(), String> {
    let (reply, _) = send(&format!("{server}/api/account/challenge"), None, None).await?;
    let challenge = reply["challenge"].as_str().ok_or("This server is too old for this app.")?;
    let host = server.split_once("://").map_or(server, |(_, host)| host);
    let signature = key.sign_in(host, challenge)?;
    let proof = json!({ "challenge": challenge, "key": hex::encode(key.public()), "signature": signature });
    sign_in(server, "key", proof).await
}

/// Asks the treasury server, and signs in first when it wants that.
async fn ask<T: DeserializeOwned>(server: &str, path: &str, body: Option<Value>, key: &Key) -> Result<T, String> {
    let url = format!("{server}/api/{path}");
    let session = || SESSION.lock().ok()?.clone().filter(|(of, _)| of == server).map(|(_, cookie)| cookie);
    let mut reply = send(&url, body.as_ref(), session()).await;
    if reply.as_ref().is_err_and(|e| e == "Sign in first.") {
        sign_in_with(server, key).await?;
        reply = send(&url, body.as_ref(), session()).await;
    }
    serde_json::from_value(reply?.0).map_err(|_| format!("{url} is not a treasury server."))
}

async fn state(server: &str, key: &Key) -> Result<State, String> {
    ask(server, "state", None, key).await
}

/// Joins the treasury on `server` that `key` owns, or creates it if there is none. A server without a treasury
/// knows no owner key yet, so that takes the name and password of its account.
pub async fn connect(server: &str, key: &Key, name: &str, password: &str) -> Result<Pairing, String> {
    let url = Url::parse(server.trim()).map_err(|_| "Enter an address like http://127.0.0.1:4000.")?;
    let here = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(here && url.scheme() == "http") {
        return Err("Use https for a server that is not on this computer.".into());
    }
    let server = url.origin().ascii_serialization();
    match sign_in_with(&server, key).await {
        Err(why) if why.starts_with(NOT_THE_OWNER) && password.is_empty() => {
            return Err(format!("{why} To create one, enter the name and password you signed up with."));
        }
        Err(why) if why.starts_with(NOT_THE_OWNER) => {
            sign_in(&server, "sign-in", json!({ "name": name, "password": password })).await?;
        }
        other => other?,
    }
    let mut now = state(&server, key).await?;
    if now.treasury.is_none() {
        let _: Value = ask(&server, "setup", Some(json!({ "owner": hex::encode(key.public()) })), key).await?;
        now = state(&server, key).await?;
    }
    let (Some(treasury), Some(status)) = (now.treasury, now.status) else {
        return Err("The server has no treasury yet. Try again.".into());
    };
    if status.owner != key.hash() {
        return Err("The treasury on this server belongs to another key.".into());
    }
    if now.passphrase == TESTNET && status.usdc != TESTNET_USDC {
        return Err("This treasury does not hold Circle's USDC.".into());
    }
    Ok(Pairing { server, treasury, usdc: status.usdc, passphrase: now.passphrase })
}

impl Pairing {
    async fn state(&self, key: &Key) -> Result<State, String> {
        let now = state(&self.server, key).await?;
        if now.treasury.as_ref() != Some(&self.treasury) || now.passphrase != self.passphrase {
            return Err("This server now has a different treasury. Disconnect to use that one.".into());
        }
        Ok(now)
    }

    /// The network's own number where it has a known address, so that the server
    /// can't stretch how long a signature lives. A local network only has test money.
    async fn ledger(&self, key: &Key) -> Result<u32, String> {
        if self.passphrase != TESTNET {
            return Ok(self.state(key).await?.ledger);
        }
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "getLatestLedger" });
        let (reply, _) = send(TESTNET_RPC, Some(&body), None).await?;
        let ledger = reply["result"]["sequence"].as_u64().and_then(|n| n.try_into().ok());
        ledger.ok_or("Stellar did not say which ledger it is at.".into())
    }

    pub fn read(&self, call: &str) -> Result<String, String> {
        let address = |a: &str| a.parse::<ScAddress>().map_err(|_| "The saved treasury is damaged. Connect again.");
        describe(&parse(call)?, &address(&self.treasury)?, &address(&self.usdc)?)
    }

    /// What the page asks for and nobody answered yet.
    pub async fn request(&self, key: &Key) -> Result<Option<String>, String> {
        Ok(self.state(key).await?.request.filter(|r| r.answer.is_none()).map(|r| r.call))
    }

    pub async fn reject(&self, key: &Key, call: &str) -> Result<(), String> {
        let body = json!({ "call": call, "rejected": true });
        ask::<Value>(&self.server, "request", Some(body), key).await.map(|_| ())
    }

    /// Without a request from the page, so that no lost password gets in the way.
    pub async fn freeze(&self, key: &Key) -> Result<String, String> {
        let treasury = self.treasury.parse().map_err(|_| "The saved treasury is damaged.")?;
        self.approve(key, &freeze(&treasury)?, &mut None).await
    }

    /// Signs and sends. `sent` is what an earlier try left behind.
    pub async fn approve(&self, key: &Key, call: &str, sent: &mut Option<Sent>) -> Result<String, String> {
        self.read(call)?; // never sign what could not be shown
        let ledger = self.ledger(key).await?;
        if !sent.as_ref().is_some_and(|s| s.call == call && ledger <= s.until) {
            let treasury = self.treasury.parse().map_err(|_| "The saved treasury is damaged.")?;
            let auth = key.sign(&parse(call)?, &treasury, &self.passphrase, ledger)?;
            *sent = Some(Sent { call: call.into(), auth, until: ledger + VALID_LEDGERS });
        }
        let auth = &sent.as_ref().expect("set above").auth;
        let body = json!({ "call": call, "auth": auth });
        let reply = ask::<Value>(&self.server, "owner", Some(body), key).await;
        let done = match reply {
            Ok(_) => "Signed and done.".into(),
            Err(e) if e == "nonce already exists for address" => {
                "The earlier try did go through. Nothing was done twice.".into()
            }
            // The server says how an earlier try ended. One more payment needs a new signature.
            Err(e) if e.starts_with("This much was sent to this address") => e,
            Err(e) => return Err(format!("Signed, but the server did not confirm it: {e}")),
        };
        *sent = None;
        Ok(done)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::async_runtime::block_on;

    #[test]
    fn only_a_safe_address_is_used() {
        let key = Key::random().unwrap();
        for server in ["http://example.com", "ftp://127.0.0.1", "http://127.0.0.1.example.com", "4000"] {
            let error = block_on(connect(server, &key, "", "")).err().unwrap();
            assert!(error.starts_with("Use https") || error.starts_with("Enter an address"), "{server}: {error}");
        }
    }

    /// A server that says what it is told to say, and remembers what it got.
    fn liar(answers: Vec<(u16, Value)>) -> (Pairing, std::sync::mpsc::Receiver<Value>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let treasury = "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP";
        let usdc = TESTNET_USDC.to_string();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let (got, all) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut answers = answers.into_iter();
            for stream in listener.incoming() {
                let mut stream = BufReader::new(stream.unwrap());
                let (mut line, mut length, mut head) = (String::new(), 0, String::new());
                while stream.read_line(&mut line).unwrap() > 2 {
                    if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                        length = n.trim().parse().unwrap();
                    }
                    head += &std::mem::take(&mut line);
                }
                let mut body = vec![0; length];
                stream.read_exact(&mut body).unwrap();
                let (code, reply) = if head.starts_with("GET /api/state") {
                    (200, json!({ "passphrase": "local", "ledger": 1_000, "treasury": treasury }))
                } else if head.starts_with("GET /api/account/challenge") {
                    (200, json!({ "challenge": "abc" }))
                } else {
                    let mut body: Value = serde_json::from_slice(&body).unwrap();
                    body["cookie"] = head.lines().find_map(|l| l.strip_prefix("cookie: ")).into();
                    got.send(body).unwrap();
                    answers.next().unwrap()
                };
                let reply = reply.to_string();
                let head = format!("HTTP/1.1 {code} x\r\nconnection: close\r\nset-cookie: tyche=new; HttpOnly\r\ncontent-length: {}\r\n\r\n", reply.len());
                stream.get_mut().write_all((head + &reply).as_bytes()).unwrap();
            }
        });
        (Pairing { server, treasury: treasury.into(), usdc, passphrase: "local".into() }, all)
    }

    #[test]
    fn a_new_signature_waits_until_it_is_known_how_the_last_one_ended() {
        let all: Vec<(String, String)> = serde_json::from_str(include_str!("calls.json")).unwrap();
        let withdraw = &all[7].0;
        let told = "This much was sent to this address on Wed, 23 Dec 2026 06:36:21 GMT and went through.";
        let (pairing, got) = liar(vec![
            (500, json!({ "error": "timed out" })),
            (409, json!({ "error": told })),
            (200, json!({ "hash": "" })),
        ]);
        let (key, mut sent) = (Key::random().unwrap(), None);
        let mut approve = || (block_on(pairing.approve(&key, withdraw, &mut sent)), got.recv().unwrap());

        let (end, first) = approve();
        assert!(end.unwrap_err().contains("timed out"));
        // It can't pay twice, whatever the server says about it.
        let (end, retry) = approve();
        assert_eq!(retry, first);
        assert_eq!(end.unwrap(), told);
        // The owner read that and wants one more.
        let (end, more) = approve();
        assert_ne!(more["auth"], first["auth"]);
        assert_eq!(end.unwrap(), "Signed and done.");
    }

    #[test]
    fn signs_in_with_the_key_when_the_session_is_over() {
        let ended = || (401, json!({ "error": "Sign in first." }));
        let (pairing, got) = liar(vec![ended(), (200, json!({})), (200, json!({}))]);
        let key = Key::random().unwrap();
        block_on(pairing.reject(&key, "call")).unwrap();
        let [first, proof, again] = [(); 3].map(|_| got.recv().unwrap());
        assert_eq!(first["cookie"], Value::Null);
        // Bound to the address that this app was given, not to anything the server says.
        let host = pairing.server.strip_prefix("http://").unwrap();
        assert_eq!(proof["signature"], key.sign_in(host, "abc").unwrap());
        assert_eq!((&again["call"], &again["cookie"]), (&first["call"], &json!("tyche=new")));

        // Another server never sees that cookie.
        let (other, got) = liar(vec![(200, json!({}))]);
        block_on(other.reject(&key, "call")).unwrap();
        assert_eq!(got.recv().unwrap()["cookie"], Value::Null);
    }

    /// The whole way through a running server and the real contract.
    #[test]
    #[ignore = "needs a server without a treasury and an account: APP_URL=http://127.0.0.1:4000 SETUP_CODE=(from its log)"]
    fn the_treasury_accepts_what_the_app_signs() {
        block_on(async {
            let server = std::env::var("APP_URL").unwrap();
            let key = Key::random().unwrap();
            let password = Key::random().unwrap().code;
            let me = json!({ "code": std::env::var("SETUP_CODE").unwrap(), "name": "owner", "password": password });
            sign_in(&server, "sign-up", me).await.unwrap();
            assert!(connect(&server, &key, "", "").await.err().unwrap().contains("enter the name and password"));
            assert!(connect(&server, &key, "owner", "not the password").await.is_err());
            let pairing = connect(&server, &key, "owner", &password).await.unwrap();
            let thief = Key::random().unwrap();
            assert!(connect(&server, &thief, "", "").await.is_err(), "another key joined");
            assert!(connect(&server, &thief, "owner", &password).await.is_err(), "another key joined");
            assert_eq!(connect(&server, &key, "", "").await.unwrap().treasury, pairing.treasury);

            let treasury: ScAddress = pairing.treasury.parse().unwrap();
            let usdc: ScAddress = pairing.usdc.parse().unwrap();
            let all: Vec<(String, String)> = serde_json::from_str(include_str!("calls.json")).unwrap();
            let mut sent = None;
            for (call, text) in &all[..6] {
                // The same requests, for this treasury.
                let mut call = parse(call).unwrap();
                call.contract_address = treasury.clone();
                let mut text = text.clone();
                if call.function_name.to_string() == "set_agent" {
                    // The server passes on only a key that it made itself.
                    let made: Value = ask(&server, "agent-key", Some(json!({})), &key).await.unwrap();
                    let hash = made["agent"].as_str().unwrap();
                    let bytes = hex::decode(hash).unwrap().try_into().unwrap();
                    call.args = vec![stellar_xdr::ScVal::Bytes(stellar_xdr::ScBytes(bytes))].try_into().unwrap();
                    text = format!("Give the agent a new key, {hash}. Its old key stops working.");
                }
                let call = to_base64(&call);
                let _: Value = ask(&server, "request", Some(json!({ "call": call })), &key).await.unwrap();
                assert_eq!(pairing.request(&key).await.unwrap().as_ref(), Some(&call));
                assert_eq!(pairing.read(&call).unwrap(), text);
                assert_eq!(pairing.approve(&key, &call, &mut sent).await.unwrap(), "Signed and done.", "{text}");
                assert_eq!(pairing.request(&key).await.unwrap(), None);
            }
            *SESSION.lock().unwrap() = None;
            assert_eq!(pairing.freeze(&key).await.unwrap(), "Signed and done.");
            assert!(SESSION.lock().unwrap().is_some(), "read the ledger without a session");

            // A withdrawal to some contract. One to the treasury itself is refused.
            let mut own = parse(&all[8].0).unwrap();
            own.contract_address = usdc;
            let me = stellar_xdr::ScVal::Address(treasury.clone());
            let to = ScAddress::Contract(stellar_xdr::ContractId(stellar_xdr::Hash([9; 32])));
            own.args = vec![me, stellar_xdr::ScVal::Address(to), own.args[2].clone()].try_into().unwrap();
            let own = to_base64(&own);
            let auth = key.sign(&parse(&own).unwrap(), &treasury, &pairing.passphrase, state(&server, &key).await.unwrap().ledger);
            let auth = auth.unwrap();
            let body = || Some(json!({ "call": own, "auth": auth }));
            let _: Value = ask(&server, "owner", body(), &key).await.unwrap();
            // An app that was restarted remembers nothing and signs anew.
            assert!(pairing.approve(&key, &own, &mut None).await.unwrap().contains("went through"));
            let again = ask::<Value>(&server, "owner", body(), &key).await;
            assert!(again.unwrap_err().contains("went through"));

            // A key that does not own the treasury, and a request turned down.
            assert!(pairing.approve(&thief, &own, &mut None).await.unwrap_err().contains("UnknownSigner"));
            let _: Value = ask(&server, "request", Some(json!({ "call": own })), &key).await.unwrap();
            pairing.reject(&key, &own).await.unwrap();
            assert_eq!(pairing.request(&key).await.unwrap(), None);
        });
    }

    fn to_base64(call: &stellar_xdr::InvokeContractArgs) -> String {
        stellar_xdr::WriteXdr::to_xdr_base64(call, stellar_xdr::Limits::none()).unwrap()
    }
}
