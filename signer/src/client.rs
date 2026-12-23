//! Talks to the treasury server. The server is not trusted: it can hold back or
//! ask for things, but it can't get a signature for something the owner did not read.
use crate::signing::{Key, VALID_LEDGERS, describe, parse};
use reqwest::{Client, Url, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::time::Duration;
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

/// `Err` holds the server's own reason.
async fn ask<T: DeserializeOwned>(url: &str, body: Option<Value>) -> Result<T, String> {
    let client = Client::builder().redirect(Policy::none()).timeout(Duration::from_secs(90)).build();
    let client = client.map_err(|e| e.to_string())?;
    let request = match body {
        Some(body) => client.post(url).json(&body),
        None => client.get(url),
    };
    let reply = request.send().await.map_err(|_| format!("Can't reach {url}."))?;
    let ok = reply.status().is_success();
    let reply: Value = reply.json().await.map_err(|_| format!("{url} is not a treasury server."))?;
    if !ok {
        return Err(reply["error"].as_str().unwrap_or("The server refused.").into());
    }
    serde_json::from_value(reply).map_err(|_| format!("{url} is not a treasury server."))
}

async fn state(server: &str) -> Result<State, String> {
    ask(&format!("{server}/api/state"), None).await
}

/// Joins the treasury on `server` that `key` owns, or creates it if there is none.
pub async fn connect(server: &str, key: &Key) -> Result<Pairing, String> {
    let url = Url::parse(server.trim()).map_err(|_| "Enter an address like http://127.0.0.1:4000.")?;
    let here = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(here && url.scheme() == "http") {
        return Err("Use https for a server that is not on this computer.".into());
    }
    let server = url.origin().ascii_serialization();
    let mut now = state(&server).await?;
    if now.treasury.is_none() {
        let _: Value = ask(&format!("{server}/api/setup"), Some(json!({ "owner": hex::encode(key.public()) }))).await?;
        now = state(&server).await?;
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
    async fn state(&self) -> Result<State, String> {
        let now = state(&self.server).await?;
        if now.treasury.as_ref() != Some(&self.treasury) || now.passphrase != self.passphrase {
            return Err("This server now has a different treasury. Disconnect to use that one.".into());
        }
        Ok(now)
    }

    /// The network's own number where it has a known address, so that the server
    /// can't stretch how long a signature lives. A local network only has test money.
    async fn ledger(&self) -> Result<u32, String> {
        if self.passphrase != TESTNET {
            return Ok(self.state().await?.ledger);
        }
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "getLatestLedger" });
        let reply: Value = ask(TESTNET_RPC, Some(body)).await?;
        let ledger = reply["result"]["sequence"].as_u64().and_then(|n| n.try_into().ok());
        ledger.ok_or("Stellar did not say which ledger it is at.".into())
    }

    pub fn read(&self, call: &str) -> Result<String, String> {
        let address = |a: &str| a.parse::<ScAddress>().map_err(|_| "The saved treasury is damaged. Connect again.");
        describe(&parse(call)?, &address(&self.treasury)?, &address(&self.usdc)?)
    }

    /// What the page asks for and nobody answered yet.
    pub async fn request(&self) -> Result<Option<String>, String> {
        Ok(self.state().await?.request.filter(|r| r.answer.is_none()).map(|r| r.call))
    }

    pub async fn reject(&self, call: &str) -> Result<(), String> {
        let body = json!({ "call": call, "rejected": true });
        ask::<Value>(&format!("{}/api/request", self.server), Some(body)).await.map(|_| ())
    }

    /// Signs and sends. `sent` is what an earlier try left behind.
    pub async fn approve(&self, key: &Key, call: &str, sent: &mut Option<Sent>) -> Result<String, String> {
        self.read(call)?; // never sign what could not be shown
        let ledger = self.ledger().await?;
        if !sent.as_ref().is_some_and(|s| s.call == call && ledger <= s.until) {
            let treasury = self.treasury.parse().map_err(|_| "The saved treasury is damaged.")?;
            let auth = key.sign(&parse(call)?, &treasury, &self.passphrase, ledger)?;
            *sent = Some(Sent { call: call.into(), auth, until: ledger + VALID_LEDGERS });
        }
        let auth = &sent.as_ref().expect("set above").auth;
        let body = json!({ "call": call, "auth": auth });
        let reply = ask::<Value>(&format!("{}/api/owner", self.server), Some(body)).await;
        let done = match reply {
            Ok(_) => "Signed and done.".into(),
            Err(e) if e == "nonce already exists for address" => {
                "The earlier try did go through. Nothing was done twice.".into()
            }
            // The server says how an earlier try ended. One more payment needs a new signature.
            Err(e) if e.starts_with("Exactly this withdrawal was sent") => e,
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
            let error = block_on(connect(server, &key)).err().unwrap();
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
                } else {
                    got.send(serde_json::from_slice(&body).unwrap()).unwrap();
                    answers.next().unwrap()
                };
                let reply = reply.to_string();
                let head = format!("HTTP/1.1 {code} x\r\nconnection: close\r\ncontent-length: {}\r\n\r\n", reply.len());
                stream.get_mut().write_all((head + &reply).as_bytes()).unwrap();
            }
        });
        (Pairing { server, treasury: treasury.into(), usdc, passphrase: "local".into() }, all)
    }

    #[test]
    fn a_new_signature_waits_until_it_is_known_how_the_last_one_ended() {
        let all: Vec<(String, String)> = serde_json::from_str(include_str!("calls.json")).unwrap();
        let withdraw = &all[7].0;
        let told = "Exactly this withdrawal was sent on Wed, 23 Dec 2026 06:36:21 GMT and went through.";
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

    /// The whole way through a running server and the real contract.
    #[test]
    #[ignore = "needs a server without a treasury: APP_URL=http://127.0.0.1:4000"]
    fn the_treasury_accepts_what_the_app_signs() {
        block_on(async {
            let server = std::env::var("APP_URL").unwrap();
            let key = Key::random().unwrap();
            let pairing = connect(&server, &key).await.unwrap();
            assert!(connect(&server, &Key::random().unwrap()).await.is_err(), "another key joined");
            assert_eq!(connect(&server, &key).await.unwrap().treasury, pairing.treasury);

            let treasury: ScAddress = pairing.treasury.parse().unwrap();
            let usdc: ScAddress = pairing.usdc.parse().unwrap();
            let all: Vec<(String, String)> = serde_json::from_str(include_str!("calls.json")).unwrap();
            let mut sent = None;
            for (call, text) in &all[..6] {
                // The same requests, for this treasury.
                let mut call = parse(call).unwrap();
                call.contract_address = treasury.clone();
                let call = to_base64(&call);
                let _: Value = ask(&format!("{server}/api/request"), Some(json!({ "call": call }))).await.unwrap();
                assert_eq!(pairing.request().await.unwrap().as_ref(), Some(&call));
                assert_eq!(&pairing.read(&call).unwrap(), text);
                assert_eq!(pairing.approve(&key, &call, &mut sent).await.unwrap(), "Signed and done.", "{text}");
                assert_eq!(pairing.request().await.unwrap(), None);
            }

            // A withdrawal back to the treasury itself: allowed, and moves nothing.
            let mut own = parse(&all[8].0).unwrap();
            own.contract_address = usdc;
            let me = stellar_xdr::ScVal::Address(treasury.clone());
            own.args = vec![me.clone(), me, own.args[2].clone()].try_into().unwrap();
            let own = to_base64(&own);
            let auth = key.sign(&parse(&own).unwrap(), &treasury, &pairing.passphrase, state(&server).await.unwrap().ledger);
            let auth = auth.unwrap();
            let body = || Some(json!({ "call": own, "auth": auth }));
            let _: Value = ask(&format!("{server}/api/owner"), body()).await.unwrap();
            // An app that was restarted remembers nothing and signs anew.
            assert!(pairing.approve(&key, &own, &mut None).await.unwrap().contains("went through"));
            let again = ask::<Value>(&format!("{server}/api/owner"), body()).await;
            assert!(again.unwrap_err().contains("went through"));

            // A key that does not own the treasury, and a request turned down.
            let thief = Key::random().unwrap();
            assert!(pairing.approve(&thief, &own, &mut None).await.unwrap_err().contains("UnknownSigner"));
            let _: Value = ask(&format!("{server}/api/request"), Some(json!({ "call": own }))).await.unwrap();
            pairing.reject(&own).await.unwrap();
            assert_eq!(pairing.request().await.unwrap(), None);
        });
    }

    fn to_base64(call: &stellar_xdr::InvokeContractArgs) -> String {
        stellar_xdr::WriteXdr::to_xdr_base64(call, stellar_xdr::Limits::none()).unwrap()
    }
}
