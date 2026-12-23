// The reference: every route, contract function, error and address.
import { CHAINS } from "../../../backend/src/chains.ts";
import { A, C, Code, Endpoint, Facts, Fields, HERE, P, Place, REPO, Request, SignIn, Try, type Page } from "./pieces.tsx";

const amount = "string of digits";

export const reference: Record<string, Page> = {
  api: {
    group: "Reference",
    title: "API reference",
    about: "Nine routes for the treasury and seven for signing in, all JSON. The dashboard uses the same ones.",
    parts: [
      { id: "basics", title: "Basics", body: (
        <Facts head={["Topic", "How it works"]} rows={[
          ["Address", <>Where your server runs. For this page that is <C>{HERE}</C>.</>],
          ["Access", <>Every route needs a session, except the ones that open it. See <A href="#api/account">Sign in</A>. Changing a treasury or its purse also needs a signature from its owner key, which no session replaces.</>],
          ["Amounts", <>Strings of digits in units of 0.0000001 USDC, so <C>"10000000"</C> is 1 USDC. Read them as big integers.</>],
          ["Times", "Milliseconds since 1970, in UTC."],
          ["Changes", <>Send <C>content-type: application/json</C>, or the server answers 415.</>],
          ["Browsers", "Pages from another site can't read the answers. Call the API from a server or a script."],
          ["How often", "Only wrong passwords are slowed down. The dashboard asks every 2 seconds."],
        ]} />
      ) },
      { id: "account", title: "Sign in", body: (
        <>
          <Endpoint method="POST" path="/api/account/sign-in" />
          <P>
            Opens a session and answers with a cookie. Send that cookie with every other request. A session ends a day
            after its last use, a week after you signed in, or when the server restarts. Then the answer is 401.
          </P>
          <SignIn />
          <Fields title="Send" rows={[
            ["name", "string", "The name you signed up with, in a team your email address. Capitals don't matter."],
            ["password", "string", "The password."],
          ]} />
          <Facts head={["Route", "Session", "What it does"]} rows={[
            [<C>GET /api/account</C>, "No", <>Tells whether someone signed up, as <C>exists</C>, and whether there is a <C>team</C>. With a session also your <C>name</C> and <C>role</C>.</>],
            [<C>POST /api/account/sign-up</C>, "No", <>Creates the one account, or the first admin of a team. Takes <C>code</C> from the server's log, <C>name</C> and <C>password</C>.</>],
            [<C>POST /api/account/join</C>, "No", <>Sets a password with a link from an admin. Takes <C>token</C> and <C>password</C>.</>],
            [<C>GET /api/account/challenge</C>, "No", <>A <C>challenge</C> for signing in with the owner key. Good for one minute and one use.</>],
            [<C>POST /api/account/key</C>, "No", <>Signs in with that key. Takes <C>challenge</C>, <C>key</C> (the public key) and <C>signature</C>, both in hex.</>],
            [<C>POST /api/account/password</C>, "Yes", <>Changes the password. Takes <C>password</C> and <C>next</C>, and ends every other session.</>],
            [<C>POST /api/account/sign-out</C>, "Yes", "Ends this session."],
          ]} />
          <P>With a <A href="#run/team">team</A>, admins also have these. A viewer's session only opens the routes with GET.</P>
          <Facts head={["Route", "What it does"]} rows={[
            [<C>GET /api/team</C>, <>Lists the <C>people</C>.</>],
            [<C>POST /api/team/invite</C>, <>Takes <C>email</C> and <C>role</C>, <C>admin</C> or <C>viewer</C>. Answers with the <C>token</C> for a link.</>],
            [<C>POST /api/team/link</C>, <>Takes an <C>id</C> and answers with a new <C>token</C>, for a lost invitation or password.</>],
            [<C>POST /api/team/role</C>, <>Takes <C>id</C> and <C>role</C>.</>],
            [<C>POST /api/team/remove</C>, <>Takes an <C>id</C>.</>],
          ]} />
          <P>
            To sign in with the owner key, sign the server's address as in the <C>Host</C> header, a line break and the
            challenge, with ML-DSA-65 and the context <C>quantum-safe-treasury-v1/sign-in</C>. That signature opens a
            session and can't move money. <A href="#scripts/ready">Example scripts</A> has the code.
          </P>
        </>
      ) },
      { id: "state", title: "Read the treasury", body: (
        <>
          <Endpoint method="GET" path="/api/state" />
          <P>Balances, limits, usage and the last refills. Everything listed under With a treasury is missing until there is one.</P>
          <Request path="/api/state" />
          <Try path="/api/state" />
          <Fields title="Server and agent" rows={[
            ["network", "string", <><C>local</C> or <C>testnet</C>.</>],
            ["passphrase", "string", "The network's name for signing."],
            ["ledger", "number", "The newest ledger. Signatures expire a number of ledgers after it."],
            ["sponsor", "string", "The account that pays network fees. It has no rights in the treasury."],
            ["wallets", "list", "The wallets that the agent tops up, one per chain. See below."],
            ["ai", "string or null", "The model that picks amounts, or null when the fixed rule does."],
            ["aiStatus", "object", "How the model did when it was last asked for an amount: at, by (ai or rule), latencyMs, modelCalls, toolCalls, and fallbackReason when the rule had to choose. Missing until it was asked."],
            ["thought", "string", "Why the agent acted or waited last time, in one sentence."],
            ["transfers", "list", "The last 20 refills and older ones that are still open, newest first."],
          ]} />
          <Fields title="With a treasury" rows={[
            ["treasury", "string", "The treasury's address, starting with C."],
            ["balance", amount, "USDC in the treasury."],
            ["oldWallets", "list", <>Earlier wallets that the treasury would still pay: <C>domain</C> and <C>account</C>.</>],
            ["purse", "object", <>What the agent may spend on the web. See <A href="#api/purse">Pay with x402</A>. Missing until there is one.</>],
            ["request", "object", <>What the signer app was last asked to sign: <C>call</C>, and <C>answer</C> once there is one. Missing until somebody asks.</>],
            ["status.owner, status.agent", "string", "SHA-256 hashes of the two public keys, in hex."],
            ["status.usdc, status.messenger", "string", "The USDC contract and Circle's bridge contract."],
            ["status.frozen", "boolean", "Whether refills are frozen."],
            ["status.policy", "object", <>The limits: <C>per_transfer</C>, <C>per_day</C>, <C>max_exposure</C> (outside at once) and <C>max_fee</C>.</>],
            ["status.usage", "object", <><C>sent_today</C>, <C>exposure</C> (outside now), <C>returned</C> (recorded so far), <C>transfers</C> (how many) and <C>day</C> (days since 1970).</>],
          ]} />
          <Fields title="Each wallet in wallets" rows={[
            ["domain, name", "number, string", <>The chain. The number is <A href="#networks/domains">Circle's</A>.</>],
            ["address", "string", "The wallet, in the format of its chain."],
            ["account", "string", "What the owner approves: the wallet itself, or on Solana its USDC token account."],
            ["floor, target", amount, "The agent acts below the first and fills up to the second."],
            ["balance", `${amount} or null`, "USDC in the wallet. Null when its chain can't be read right now. This and the rest need a treasury."],
            ["trouble", "string", "Why no refill can go there, such as a missing token account on Solana. Usually missing."],
            ["onTheWay", amount, "USDC that left Stellar, or may have, and is not in the wallet yet."],
            ["approved", "boolean", "Whether the owner approved it."],
            ["thought", "string", "Why the agent acted or waited for this wallet."],
          ]} />
          <Fields title="Each refill in transfers" rows={[
            ["domain", "number", "The chain it went to."],
            ["hash", "string", "The Stellar transaction."],
            ["amount", amount, "What left the treasury, fee included."],
            ["status", "string", <><C>sending</C>, <C>burned</C> (it left Stellar), <C>undelivered</C> (Circle did not pass it on), <C>arrived</C> or <C>failed</C>.</>],
            ["at", "number", "When the agent sent it."],
            ["why", "string", "The agent's reason."],
            ["by", "string", <><C>rule</C> or <C>ai</C>. A model writes its own reason, so don't take that text for a fact.</>],
            ["sequence, validUntil, terms", "number, number, string", "Its number in the treasury, the last ledger it can land in, and everything it says as one text."],
          ]} />
        </>
      ) },
      { id: "money", title: "Read payments", body: (
        <>
          <Endpoint method="GET" path="/api/money" />
          <P>
            USDC that went in or out, oldest first, read from the network's own events. Stellar's servers forget those
            after about a week, so the server saves what it has read. The list holds the last 1,000.
          </P>
          <Request path="/api/money" />
          <Try path="/api/money" />
          <Fields rows={[
            ["since", "number", "Where the history starts. Nothing is known about the time before."],
            ["balance", amount, "USDC in the treasury now."],
            ["list[].hash", "string", "The Stellar transaction."],
            ["list[].id", "string", "The event. One transaction can hold several."],
            ["list[].at", "number", "When it happened."],
            ["list[].amount", amount, "Always positive."],
            ["list[].out", "boolean", "True when it left the treasury."],
            ["list[].other", "string or null", "The address on the other side. Null when USDC was made or destroyed."],
            ["list[].refill", "number", "The chain that the agent sent it to. Missing on all other payments."],
          ]} />
        </>
      ) },
      { id: "report", title: "Read the books", body: (
        <>
          <Endpoint method="GET" path="/api/report" />
          <P>
            What came in, what went out, what it cost and what is left in a period, with an explanation in words. The
            query names the <C>period</C> (<C>day</C>, <C>month</C> or <C>last</C>), and <C>from</C> and <C>to</C> in
            milliseconds. An AI model writes the words when the server has one. It gets the amounts only, and its text is
            dropped when it holds a number that is not in the figures.
          </P>
          <Fields rows={[
            ["books", "object", <>The figures. <C>opening + cameIn − refills − toPurse − withdrawn = closing</C>, and <C>result</C> is what came in less withdrawals, fees and purchases.</>],
            ["text", "string", "The books in words."],
            ["by", "string", <><C>ai</C>, or <C>rule</C> for the fixed words.</>],
            ["isWriting", "boolean", "True while the model still writes. Ask again in a few seconds."],
            ["since", "number", "Where the history starts. Nothing else is in the answer when the period is older."],
          ]} />
        </>
      ) },
      { id: "rates", title: "Read exchange rates", body: (
        <>
          <Endpoint method="GET" path="/api/rates" />
          <P>
            What one US dollar is worth in other currencies, from the European Central Bank through Frankfurter. They
            change once per working day. No limit or transfer uses them.
          </P>
          <Request path="/api/rates" />
          <Try path="/api/rates" />
          <Fields rows={[
            ["date", "string", "The day of the rates. The whole answer is null until the server has some."],
            ["rates", "object", <>Currency codes and numbers, such as <C>"IDR": 18430</C>.</>],
          ]} />
        </>
      ) },
      { id: "setup", title: "Create the treasury", body: (
        <>
          <Endpoint method="POST" path="/api/setup" />
          <P>
            Deploys the contract with your public key as the owner. A server holds one treasury, so this works once and
            answers 409 after that.
          </P>
          <Fields title="Send" rows={[["owner", "string", "An ML-DSA-65 public key in hex. The key is 1,952 bytes, so this is 3,904 characters."]]} />
          <Fields title="Get" rows={[["treasury", "string", "The new treasury's address."]]} />
          <Code label="create.ts, in the folder of the repository" lang="ts">{`import { writeFileSync } from "node:fs";
import { keyFromSeed, toHex } from "./backend/src/treasury.ts";
import { withPassword } from "./examples/session.ts";

const session = await withPassword("${HERE}");

// Save the key first. "wx" stops here if a backup is already there.
const seed = crypto.getRandomValues(new Uint8Array(32));
writeFileSync("treasury-owner-key.json", JSON.stringify({ ownerSeed: toHex(seed) }), { flag: "wx", mode: 0o600 });

const answer = await fetch("${HERE}/api/setup", {
  method: "POST",
  headers: { "content-type": "application/json", ...session },
  body: JSON.stringify({ owner: toHex(keyFromSeed(seed).publicKey) }),
});
console.log(await answer.json());`}</Code>
        </>
      ) },
      { id: "owner", title: "Send an owner call", body: (
        <>
          <Endpoint method="POST" path="/api/owner" />
          <P>
            Passes on a call that the owner already signed, waits for the network and pays the fee. It accepts the{" "}
            <A href="#contract/functions">owner functions</A> of this treasury and its purse, and USDC transfers out of the
            treasury. Everything else gets status 400. A freeze is the one call that works without a session, so that an emergency
            doesn't wait for a password.
          </P>
          <Fields title="Send" rows={[
            ["call", "string", "The contract call: InvokeContractArgs as XDR in base64."],
            ["auth", "string", "The signature: SorobanAuthorizationEntry as XDR in base64."],
          ]} />
          <Fields title="Get" rows={[["hash", "string", "The Stellar transaction. It is final when you get this."]]} />
          <P>
            When the same amount went to the same address before, or nobody can tell any more, the answer is 409 once and
            says how it ended. Nothing is sent then. <A href="#sign">Sign as the owner</A> has a complete example.
          </P>
        </>
      ) },
      { id: "request", title: "Ask the signer app", body: (
        <>
          <Endpoint method="POST" path="/api/request" />
          <P>
            Leaves a call for the owner's signer app, which shows it in plain words and signs only after a yes. A new request replaces the last one. The answer appears as <C>request.answer</C> in the state.
          </P>
          <Fields title="Send" rows={[["call", "string", "The contract call: InvokeContractArgs as XDR in base64."]]} />
          <P>You get an empty object. A call that the app doesn't sign gets status 400.</P>
        </>
      ) },
      { id: "agent-key", title: "Change the agent's key", body: (
        <>
          <Endpoint method="POST" path="/api/agent-key" />
          <P>
            Prepares a new key for the agent and returns its hash. Send an empty object. Nothing changes until the owner
            signs <C>set_agent</C> with that hash. The old key stops working in that moment.
          </P>
          <Fields title="Get" rows={[["agent", "string", "SHA-256 hash of the new public key, in hex."]]} />
        </>
      ) },
      { id: "purse", title: "Pay with x402", body: (
        <>
          <Endpoint method="POST" path="/api/purse" />
          <P>
            Creates the agent's purse, a second contract with its own USDC. Send an empty object. It starts empty and
            without payees. A treasury has one, so this answers 409 after that.
          </P>
          <Fields title="Get" rows={[["purse", "string", "The purse's address."]]} />
          <Endpoint method="POST" path="/api/pay" />
          <P>
            The agent opens a web address. When it answers 402 with an x402 version 2 offer for USDC on this network, the
            agent checks the offer, pays from the purse and opens the address again. It follows no redirect, opens no
            private address and reads at most 256 KB. One request runs at a time.
          </P>
          <Fields title="Send" rows={[["url", "string", "An address that starts with https://."]]} />
          <Fields title="Get" rows={[
            ["body", "string", "What the service answered. It comes from a stranger, so don't trust it."],
            ["paid", "object", <><C>amount</C>, <C>payTo</C>, <C>status</C> and <C>hash</C>. Missing when it was free.</>],
          ]} />
          <P>
            Status 422 says why nothing was bought. If a payment may still go through, the text says so, and the same
            payment is sent again when you try again. If one went through but the answer got lost, the next try says
            that and pays nothing. Only the one after that pays again.
          </P>
          <Fields title="purse in the state" rows={[
            ["address, balance", `string, ${amount}`, "The purse's address and its USDC."],
            ["limits", "object", <><C>per_payment</C> and <C>per_day</C>.</>],
            ["paidToday", amount, "Since midnight UTC."],
            ["payees", "list of strings", "The addresses that the agent may pay."],
            ["payments", "list", <>The last 20, newest first: <C>url</C>, <C>payTo</C>, <C>amount</C>, <C>at</C>, <C>hash</C>, <C>delivered</C> and <C>status</C>, which is <C>sending</C>, <C>paid</C>, <C>unpaid</C> or <C>forgotten</C>.</>],
            ["demo", "object", "On a local network, the addresses of the test shop and its payee."],
          ]} />
        </>
      ) },
      { id: "other", title: "Routes that are not listed", body: (
        <P>
          The server has two more routes for our own tests. They can change or go away at any time, so don't build on them.
        </P>
      ) },
    ],
  },

  contract: {
    group: "Reference",
    title: "Smart contract",
    about: "The treasury is one Soroban contract that is its own account. It checks ML-DSA-65 signatures itself.",
    parts: [
      { id: "functions", title: "Functions", body: (
        <>
          <Facts head={["Function", "Who", "What it does"]} rows={[
            [<C>bridge(transfer, signature)</C>, "Agent", "Sends USDC to an approved wallet through Circle, inside every limit."],
            [<C>freeze(valid_until, signature)</C>, "Agent", "Stops refills when someone else uses the agent's key. Only the owner can undo it."],
            [<C>set_policy(policy)</C>, "Owner", "Replaces the limits."],
            [<C>set_destination(domain, recipient, approved)</C>, "Owner", "Approves a wallet on another chain, or removes it."],
            [<C>set_frozen(frozen)</C>, "Owner", "Stops or allows refills. The owner can still withdraw."],
            [<C>record_return(total)</C>, "Owner", "Records how much was spent or sent back since the start. It can't go down."],
            [<C>withdraw_all(to)</C>, "Owner", "Sends all the USDC that is there when it lands to a Stellar address."],
            [<C>set_agent(agent)</C>, "Owner", "Gives the agent another key."],
            [<C>set_owner(public_key, proof)</C>, "Owner", "Hands control to a new key. The new key signs too, so a typing mistake can't lock the treasury."],
            [<C>status()</C>, "Anyone", "Returns key hashes, limits and usage."],
            [<C>is_approved(domain, recipient)</C>, "Anyone", "Tells whether a wallet is approved."],
          ]} />
          <P>
            To withdraw an amount, the owner signs a normal <C>transfer</C> on the USDC contract with the treasury as the sender.
            There is no upgrade function: nobody can change the code later, including us.
          </P>
          <P>Neither the dashboard nor the signer app offers <C>set_owner</C> yet. The server passes it on when a script signs it.</P>
        </>
      ) },
      { id: "purse", title: "The purse", body: (
        <>
          <P>
            The purse is a second contract, and also its own account. The agent signs for it, but only for one plain USDC
            transfer to a payee that the owner approved, inside the limits. The purse asks the treasury for the agent's
            key and for the freeze, so both count here at once.
          </P>
          <Facts head={["Function", "Who", "What it does"]} rows={[
            [<C>set_limits(limits)</C>, "Owner", <>Replaces <C>per_payment</C> and <C>per_day</C>.</>],
            [<C>set_payee(payee, approved)</C>, "Owner", "Approves a Stellar address, or removes it. Up to 20."],
            [<C>take_back()</C>, "Owner", "Sends all the USDC in the purse back to the treasury. Also while refills are frozen."],
            [<C>status()</C>, "Anyone", "Returns the treasury, limits, usage and payees."],
          ]} />
          <P>To fund it, the owner signs a normal USDC <C>transfer</C> from the treasury to the purse.</P>
        </>
      ) },
      { id: "types", title: "Data", body: (
        <>
          <Code label="Rust" lang="rust">{`pub struct Policy {
    pub per_transfer: i128,
    pub per_day: i128,
    pub max_exposure: i128,
    pub max_fee: i128,
}

pub struct Transfer {
    pub amount: i128,
    pub domain: u32,            // Circle's number for the chain
    pub recipient: BytesN<32>,  // an EVM address with zeros in front, or a Solana token account
    pub max_fee: i128,
    pub reason: Symbol,
    pub sequence: u64,          // must equal usage.transfers
    pub valid_until: u32,       // last ledger it may land in
}

pub struct Usage {
    pub day: u64,
    pub sent_today: i128,
    pub exposure: i128,
    pub returned: i128,
    pub transfers: u64,
}

pub struct Signature {
    pub public_key: BytesN<1952>,
    pub signature: BytesN<3309>,
}`}</Code>
          <P>All amounts have 7 decimals. Circle's bridge moves 6, so the last digit of a refill must be zero.</P>
        </>
      ) },
      { id: "bridge", title: "What the agent signs", body: (
        <>
          <P>
            The agent signs the pair of treasury address and <C>Transfer</C> as XDR. It never signs for the account, so
            its key can't withdraw or cancel something the owner signed. The contract then checks, in this order:
          </P>
          <ol className="steps">
            <li>The public key is the agent's, and the signature matches.</li>
            <li>The sequence number is the next one, and the signature runs out within the next 720 ledgers, about an hour. Each signature works once.</li>
            <li>Transfers are not frozen.</li>
            <li>The amount is above zero, and the fee is within the limit and at most a tenth of the amount.</li>
            <li>The owner approved this wallet.</li>
            <li>The amount fits the limits per transfer, per day and outside at once.</li>
            <li>Circle's contract has no allowance left that the owner gave it by hand. The transfer would replace it.</li>
          </ol>
        </>
      ) },
      { id: "contexts", title: "Signature contexts", body: (
        <>
          <P>Every signature carries one of these strings, so one made for one purpose can't be used for another.</P>
          <Facts head={["Context", "Signed by", "For"]} rows={[
            [<C>quantum-safe-treasury-v1/auth</C>, "Owner", "Any owner function and withdrawals."],
            [<C>quantum-safe-treasury-v1/transfer</C>, "Agent", "A refill."],
            [<C>quantum-safe-treasury-v1/freeze</C>, "Agent", "The treasury's address and the last ledger, to freeze refills."],
            [<C>quantum-safe-treasury-v1/purse</C>, "Agent", "A payment from the purse."],
            [<C>quantum-safe-treasury-v1/new-owner</C>, "The new owner key", "The treasury's address, as proof for set_owner."],
            [<C>quantum-safe-treasury-v1/sign-in</C>, "Owner", "Opening a session on a server. The contract never accepts it."],
          ]} />
        </>
      ) },
      { id: "events", title: "Events", body: (
        <>
          <P>The first topic is the event's name. More topics are in the second column.</P>
          <Facts head={["Event", "Topics", "Data"]} rows={[
            [<C>bridged</C>, <><C>domain</C>, <C>recipient</C></>, <><C>amount</C>, <C>max_fee</C>, <C>reason</C>, <C>sequence</C></>],
            [<C>policy_set</C>, "", <C>policy</C>],
            [<C>destination_set</C>, <><C>domain</C>, <C>recipient</C></>, <C>approved</C>],
            [<C>frozen_set</C>, "", <C>frozen</C>],
            [<C>return_recorded</C>, "", <><C>amount</C>, <C>exposure</C></>],
            [<C>agent_set</C>, "", <C>agent</C>],
            [<C>owner_set</C>, "", <C>owner</C>],
          ]} />
        </>
      ) },
      { id: "storage", title: "Storage", body: (
        <P>
          After each refill or owner action the contract's data stays on the network for at least 30 more days, and up to
          90. If nobody touches the treasury for longer, the network archives it, and it has to be restored before it
          works again. The money is not lost. The whole contract is in <A href={`${REPO}/blob/main/smart-contract/treasury/src/lib.rs`}>one file on GitHub</A>.
        </P>
      ) },
    ],
  },

  errors: {
    group: "Reference",
    title: "Errors",
    about: "Every error answer is JSON with one field, error. The status says who refused and the text says why.",
    parts: [
      { id: "status", title: "Status codes", body: (
        <Facts head={["Status", "What it means"]} rows={[
          ["400", "The request is not right: bad JSON, bad XDR, or a call the server doesn't pass on."],
          ["401", "There is no session, or it has ended. Sign in."],
          ["403", "The password, the setup code, the link or the key is wrong, only an admin may do this, or the request came from another site."],
          ["404", "There is no such route."],
          ["409", "There is no treasury or account yet, there is one already, or this withdrawal was sent before."],
          ["413, 415", "The body is over 64,000 characters, or not sent as application/json."],
          ["421", <>The server was reached under a name it doesn't know. Use its IP address, <C>localhost</C> or the name in <C>HOST</C> or <C>DOMAIN</C>.</>],
          ["422", "The network or the contract refused the call. Nothing changed."],
          ["429", "Too many wrong passwords. The text says how long to wait."],
          ["500", "Something broke on the server or the network. Its log says what. An owner call may still go through."],
          ["502, 503", "Supabase Auth, which keeps the team, refused something or did not answer."],
        ]} />
      ) },
      { id: "contract", title: "What the contract says", body: (
        <>
          <P>With status 422 the text is one of these names. If another contract refused, such as USDC when the balance is too low, it is that contract's message.</P>
          <Facts head={["Name", "What happened", "What to do"]} rows={[
            [<C>UnknownSigner</C>, "This key may not sign for that.", <>Compare the key's hash with <C>status.owner</C>.</>],
            [<C>InvalidSignature</C>, "The signature doesn't match.", "Check the signed bytes and the context."],
            [<C>StaleTransfer</C>, "The agent's signature was used before, has expired or is good for too long.", "Read the state and sign again."],
            [<C>Frozen</C>, "Refills are frozen, by the owner or by the agent.", "Unfreeze, if you are the owner."],
            [<C>InvalidAmount</C>, <>The amount is zero or below, a transfer or its fee is not a multiple of 10, or the recorded total is not higher than before, or it is more than went out. For <C>withdraw_all</C>: the treasury is empty.</>, <>Compare it with <C>status.usage</C>.</>],
            [<C>DestinationNotApproved</C>, "The owner never approved this wallet.", "Approve it first."],
            [<C>FeeTooHigh</C>, "The bridge asks for more than the owner allows, or for over a tenth of the amount.", <>Wait, or raise <C>max_fee</C>.</>],
            [<C>OverTransferLimit</C>, "More than one refill may move.", "Send less."],
            [<C>OverDailyLimit</C>, "More than one day may move.", "Wait until midnight UTC."],
            [<C>OverExposureLimit</C>, "Too much money would be outside.", "Record what was spent."],
            [<C>InvalidPolicy</C>, "A limit is negative.", "Use zero or more."],
            [<C>KeysMustDiffer</C>, "Owner and agent would have the same key.", "Make a new key for one of them."],
            [<C>AllowanceInUse</C>, "Circle's contract still has an allowance that the owner gave it by hand.", "Use it up, let it run out or set it to zero."],
          ]} />
          <P>
            The purse uses some of the same names, and these: <C>NotAPayment</C> (anything but one plain USDC
            transfer), <C>PayeeNotApproved</C>, <C>OverPaymentLimit</C>, <C>InvalidLimits</C>, <C>InvalidPayee</C> (the
            purse itself or the USDC contract) and <C>TooManyPayees</C>.
          </P>
          <P>
            One more comes from Stellar itself: <C>nonce already exists for address</C>. The network took this signature
            before, so the earlier try did go through.
          </P>
        </>
      ) },
    ],
  },

  networks: {
    group: "Reference",
    title: "Networks and addresses",
    about: "What the server talks to on testnet. On a local network it makes its own test USDC and runs Circle's contracts itself.",
    parts: [
      { id: "contracts", title: "Contracts", body: (
        <>
          <P>All of them belong to Circle. On the EVM chains, the bridge has the same address everywhere.</P>
          <Facts head={["Contract", "Address"]} rows={[
            ["USDC on Stellar testnet", <Place value="CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" />],
            ["Bridge on Stellar testnet (CCTP)", <Place value="CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP" />],
            ...CHAINS.map((c) => [`USDC on ${c.name}'s testnet`, <Place value={c.usdc} />]),
            ["Bridge on the EVM testnets (CCTP)", <Place value={CHAINS[0].transmitter} />],
            ["Bridge on Solana devnet (CCTP)", <Place value={CHAINS.find((c) => c.isSolana)!.transmitter} />],
          ]} />
        </>
      ) },
      { id: "services", title: "Services", body: (
        <Facts head={["Service", "Address"]} rows={[
          ["Stellar RPC, testnet", <Place value="https://soroban-testnet.stellar.org" />],
          ["Stellar RPC, local", <Place value="http://localhost:8000/rpc" />],
          ...CHAINS.map((c) => [`${c.name} RPC, testnet`, <Place value={c.rpc} />]),
          ["Base and Ethereum RPC, local copies", <><Place value="http://localhost:8545" /> <Place value="http://localhost:8546" /></>],
          ["Circle's bridge API, sandbox", <Place value="https://iris-api-sandbox.circle.com" />],
          ["Exchange rates", <Place value="https://api.frankfurter.dev" />],
        ]} />
      ) },
      { id: "domains", title: "Circle's numbers for chains", body: (
        <Facts head={["Chain", "Domain"]} rows={[["Stellar", <C>27</C>], ...CHAINS.map((c) => [c.name, <C>{c.domain}</C>])]} />
      ) },
      { id: "links", title: "Useful links", body: (
        <ul className="points">
          <li><A href="https://faucet.circle.com">Circle's faucet</A> gives free test USDC for Stellar and other test networks.</li>
          <li><A href="https://stellar.expert/explorer/testnet">Stellar Expert</A> shows every transaction on testnet. Look at <A href="https://stellar.expert/explorer/testnet/contract/CCTPQF7HL2HFQ74JIWOEXCWACVT3KNGOQGR43GGVBJNBFWB5YUFK3AIM">a treasury there</A> and <A href="https://stellar.expert/explorer/testnet/tx/f0331e23deb25f9b8ec3449c24b9998526df598701f767dec6aa9149e92ee7ad">its first transfer to Base</A>.</li>
          <li><A href="https://developers.stellar.org/docs/tokens/cross-chain-transfers">Stellar's page on cross-chain transfers</A> lists Circle's contracts.</li>
        </ul>
      ) },
    ],
  },
};
