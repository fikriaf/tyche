# Attacks and defences, in MITRE's terms

Thieves of crypto money, such as the groups that work for North Korea, rarely break a contract. They come through the browser, a package, a fake job offer or a page that shows one thing and has another signed. This lists those ways, what stops them here, and what does not.

[`tyche.owl`](tyche.owl) is the source: an OWL file that builds on [D3FEND](https://d3fend.mitre.org) 1.6.0. Any ontology editor opens it. The tables below come from it.

**No program can promise that an extension or a hijacked computer does no harm.** The strongest protection is the signer app on a computer that is used for nothing else.

<!-- check.py writes this -->
| Attack | ATT&CK | Result | What is left |
|---|---|---|---|
| A browser extension copies the owner's key | [T1555.003](https://attack.mitre.org/techniques/T1555/003/) Credentials from Web Browsers | Held in the signer app only | With the key in the browser, everything is gone. That mode is for demos. |
| An extension or a hijacked server swaps the address of a withdrawal | [T1565.002](https://attack.mitre.org/techniques/T1565/002/) Transmitted Data Manipulation | Held in the signer app only | An owner who takes the missing characters from the web page instead of their own wallet. On Solana the app shows the token account, which the owner does not know, and asks for nothing. |
| An extension shows its own address where the treasury's should be | [T1565.003](https://attack.mitre.org/techniques/T1565/003/) Runtime Data Manipulation | Open | This program is not asked. The page and the signer app both show the address, and the page says to compare them. |
| An extension uses the owner's open session | [T1185](https://attack.mitre.org/techniques/T1185/) Browser Session Hijacking | Limited | It sees the balances, puts requests in front of the signer app, and lets the agent buy from approved payees inside the purse's limits. |
| Another site steals a click | [T1204.001](https://attack.mitre.org/techniques/T1204/001/) Malicious Link | Held | Nothing that we know of. |
| A copy of the page asks the owner to sign in | [T1566.002](https://attack.mitre.org/techniques/T1566/002/) Spearphishing Link | Limited | A stolen password opens the dashboard and moves no money. A signature made for the copy opens nothing here. |
| A package or build tool is hijacked | [T1195.001](https://attack.mitre.org/techniques/T1195/001/) Compromise Software Dependencies and Development Tools | Limited | A release that nobody finds out about within two weeks. In the server it has the agent's key and what that may do. The signer app has packages of its own. |
| The network sends Circle's address somewhere else | [T1557](https://attack.mitre.org/techniques/T1557/) Adversary-in-the-Middle | Held | Nothing is sent while the real one can't be reached. |
| Someone copies the agent's key from the server | [T1552.001](https://attack.mitre.org/techniques/T1552/001/) Credentials In Files | Limited | The day's limit, once, to a wallet that the owner approved. |
| The owner runs a program from a fake job offer | [T1204.002](https://attack.mitre.org/techniques/T1204/002/) Malicious File | Open | Everything. Keep the signer app on a computer that is used for nothing else. |

| Defence | D3FEND | How | Proof | Against |
|---|---|---|---|---|
| Every order carries the owner's ML-DSA-65 signature | [D3-MAN](https://d3fend.mitre.org/technique/d3f:MessageAuthentication/) Message Authentication | The contract checks it. No server, page or agent can stand in. | [`test.rs`](../../smart-contract/treasury/src/test.rs): agent_cannot_sign_for_the_account | An extension uses the owner's open session; A copy of the page asks the owner to sign in; Someone copies the agent's key from the server |
| The owner's key is in another program than the browser | [D3-KBPI](https://d3fend.mitre.org/technique/d3f:Kernel-basedProcessIsolation/) Kernel-based Process Isolation | The signer app keeps it in the system's keychain. Extensions run in the browser and can't reach it. | [`main.rs`](../../signer/src/main.rs): fn entry() | A browser extension copies the owner's key; An extension uses the owner's open session |
| The signer app says what the bytes do, or refuses | [D3-CV](https://d3fend.mitre.org/technique/d3f:ContentValidation/) Content Validation | The words come from the bytes that get signed, not from the page. | [`signing.rs`](../../signer/src/signing.rs): refuses_what_it_cannot_explain | An extension or a hijacked server swaps the address of a withdrawal; An extension uses the owner's open session |
| The signer app leaves out 8 characters of an address | none fits | The owner fills them in from their own wallet. The place is different for each request and can't be foreseen, so a similar address does not pass. | [`signing.rs`](../../signer/src/signing.rs): money_goes_only_where_the_owner_knows_the_address | An extension or a hijacked server swaps the address of a withdrawal |
| The page asks to compare the treasury's address with the signer app | none fits | People have to do it. Nothing forces them. | [`parts.tsx`](../../frontend/src/parts.tsx): Compare the address with the one in your signer app | An extension shows its own address where the treasury's should be |
| No other site may frame the page, open it and keep a hand on it, or read from it | [D3-ACH](https://d3fend.mitre.org/technique/d3f:ApplicationConfigurationHardening/) Application Configuration Hardening | Headers on every answer, errors too. | [`withdraw.test.ts`](../../backend/test/withdraw.test.ts): no answer can be framed or read by another site, errors included | Another site steals a click |
| A click signs nothing in the moment when the window comes to the front | none fits | 0.7 seconds. The signer app waits a second. Freezing never waits. | [`treasury.test.ts`](../../frontend/test/treasury.test.ts): a click that lands as the window comes to the front signs nothing, except to freeze | Another site steals a click |
| The session goes to this server only | [D3-CTS](https://d3fend.mitre.org/technique/d3f:CredentialTransmissionScoping/) Credential Transmission Scoping | The cookie is HttpOnly and SameSite=Strict, and the server refuses calls from other sites. | [`account.test.ts`](../../backend/test/account.test.ts): the cookie is out of reach of scripts and other sites, and the disk holds no password | Another site steals a click; A copy of the page asks the owner to sign in |
| Signing in with the key names the server's address | [D3-CTS](https://d3fend.mitre.org/technique/d3f:CredentialTransmissionScoping/) Credential Transmission Scoping | What a copy of the page collects opens nothing here. | [`guard.test.ts`](../../backend/test/guard.test.ts): a sign-in made for another server's address opens nothing here | A copy of the page asks the owner to sign in |
| The contract limits the agent | [D3-OLV](https://d3fend.mitre.org/technique/d3f:OperationalLogicValidation/) Operational Logic Validation | Per transfer, per day, outside Stellar at once, the fee, and only to wallets that the owner approved. | [`test.rs`](../../smart-contract/treasury/src/test.rs): limits_are_inclusive_and_enforced | Someone copies the agent's key from the server; A package or build tool is hijacked |
| The server freezes the treasury after a transfer that it did not make | [D3-AL](https://d3fend.mitre.org/technique/d3f:AccountLocking/) Account Locking | It compares the contract's own count and sum with what it signed. | [`agent.test.ts`](../../backend/test/agent.test.ts): a transfer is ours only if we wrote it down, word for word | Someone copies the agent's key from the server |
| The owner can give the agent a new key | [D3-CRO](https://d3fend.mitre.org/technique/d3f:CredentialRotation/) Credential Rotation | The old one stops at once. | [`e2e-local.ts`](../../scripts/e2e-local.ts): agent pays with its new key | Someone copies the agent's key from the server |
| npm packages wait two weeks and run nothing while they are installed | [D3-TL](https://d3fend.mitre.org/technique/d3f:TrustedLibrary/) Trusted Library | Every version is exact, and the images of the demo are named by their hash. | [`.npmrc`](../../.npmrc): min-release-age=14 | A package or build tool is hijacked |
| Lock files name every package and its hash | [D3-SWI](https://d3fend.mitre.org/technique/d3f:SoftwareInventory/) Software Inventory | npm ci takes nothing else. | [`package-lock.json`](../../package-lock.json): "integrity" | A package or build tool is hijacked |
| The contract that is built is the one in the README | [D3-SBV](https://d3fend.mitre.org/technique/d3f:ServiceBinaryVerification/) Service Binary Verification | Every pull request builds it and compares the hash. | [`check.yml`](../../.github/workflows/check.yml): The contracts build to the hashes in the README | A package or build tool is hijacked |
| Circle, Stellar and Base are asked over TLS, and a wrong certificate ends the call | [D3-ET](https://d3fend.mitre.org/technique/d3f:EncryptedTunnels/) Encrypted Tunnels | Without a fee from Circle nothing is sent. | [`withdraw.test.ts`](../../backend/test/withdraw.test.ts): without a fee from Circle nothing is sent, and one transfer once it is back | The network sends Circle's address somewhere else |
| The server passes on no key for the agent that it does not have | [D3-DLV](https://d3fend.mitre.org/technique/d3f:DomainLogicValidation/) Domain Logic Validation | Else its alarm for thefts would be blind. A theft also voids a request that is waiting. | [`loop.test.ts`](../../backend/test/loop.test.ts): only a key that this server has becomes the agent's, and a theft voids the request for it | Someone copies the agent's key from the server; An extension uses the owner's open session |
<!-- end -->

"None fits" means that D3FEND has no technique for it.

## Check it

`check.py` needs only Python and MITRE's ontology (7 MB, MIT license), which is not in this repository:

```bash
curl -Lo document/mitre/d3fend.owl https://d3fend.mitre.org/ontologies/d3fend.owl
```

```bash
python3 document/mitre/check.py
```

It fails when a term is not in D3FEND, when a file or a test that is named here is gone, or when an attack is called held and nothing counters it.
