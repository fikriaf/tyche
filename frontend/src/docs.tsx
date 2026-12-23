// The documentation: what Tyche does, examples, and how a developer works with it.
import "@fontsource-variable/plus-jakarta-sans";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "./theme/tyche.css";
import "./theme/layers.css";
import "./dashboard.css";
import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "@astryxdesign/core/AppShell";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { LayerProvider } from "@astryxdesign/core/Layer";
import { Link } from "@astryxdesign/core/Link";
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import { VStack } from "@astryxdesign/core/VStack";
import { Theme } from "@astryxdesign/core/theme";
import { ArrowLeft } from "lucide-react";
import { tycheTheme } from "./theme/tyche.js";

const REPO = "https://github.com/rade-nugroho/Stellar";

// ---------- pieces ----------

const P = ({ children }: { children: ReactNode }) => <Text as="p" display="block">{children}</Text>;
const C = ({ children }: { children: ReactNode }) => <code>{children}</code>;

function Code({ children, label }: { children: string; label: string }) {
  const toast = useToast();
  return (
    <figure className="code">
      <figcaption>
        <Text type="supporting" color="secondary">{label}</Text>
        <Button
          label="Copy"
          size="sm"
          variant="ghost"
          onClick={() => navigator.clipboard.writeText(children).then(
            () => toast({ body: "Copied." }),
            () => toast({ type: "error", body: "The browser did not allow copying. Select the text instead." }),
          )}
        />
      </figcaption>
      <pre tabIndex={0}><code>{children}</code></pre>
    </figure>
  );
}
const Facts = ({ head, rows }: { head: [string, string]; rows: [ReactNode, ReactNode][] }) => (
  <div className="scroll" tabIndex={0} role="region" aria-label={head.join(" and ")}>
    <table className="facts">
      <thead><tr>{head.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
      <tbody>{rows.map(([name, about], i) => <tr key={i}><th scope="row">{name}</th><td>{about}</td></tr>)}</tbody>
    </table>
  </div>
);
const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <VStack gap={3}><Heading level={3}>{title}</Heading>{children}</VStack>
);
const Endpoint = ({ method, path, children }: { method: "GET" | "POST"; path: string; children: ReactNode }) => (
  <section className="group">
    <h3 className="endpoint"><span>{method}</span> <code>{path}</code></h3>
    <VStack gap={3}>{children}</VStack>
  </section>
);

// ---------- the text ----------

const here = location.origin;

const PARTS: Record<string, [group: string, title: string, body: ReactNode]> = {
  start: ["Guide", "What Tyche does", (
    <>
      <P>
        Tyche keeps your USDC in a treasury on Stellar and keeps a wallet on Base topped up from it. You set the limits,
        an agent sends the refills, and the contract on Stellar checks every one of them.
      </P>
      <Banner status="info" title="This runs on test networks" description="The USDC is test money, and nobody has audited the contract. Don't put real money in it." />
      <Facts head={["Word", "What it means"]} rows={[
        ["Treasury", "A contract on Stellar that holds your USDC. Only your owner key can withdraw from it."],
        ["Owner key", "The key that controls everything. It belongs in the signer app. For a demo it can live in your browser instead."],
        ["Agent", "A program that watches your Base wallet and asks for a refill when it runs low. It has its own key, which can't withdraw or change limits. If someone else uses that key, the agent freezes transfers."],
        ["Outside", "Money that left Stellar and is not recorded as spent yet. The contract stops refills when too much is outside."],
      ]} />
    </>
  )],
  first: ["Guide", "First steps", (
    <>
      <ol className="steps">
        <li><strong>Create your treasury.</strong> Connect the signer app to <C>{here}</C>. For a quick demo, open the <Link href="/dashboard" hasUnderline>dashboard</Link> and make the key in your browser instead. A backup file downloads.</li>
        <li><strong>Approve your Base wallet.</strong> The agent can only send to a wallet you approved.</li>
        <li><strong>Add USDC.</strong> Send it to your treasury address, or scan the QR code. On testnet you can get free test USDC from Circle.</li>
        <li><strong>Check the limits.</strong> Rules has three: per transfer, per day, and the most that may be outside at once.</li>
        <li><strong>Set a password.</strong> If your key is in the browser, Settings can lock it, so moving money takes this browser and your password.</li>
      </ol>
      <P>If something looks wrong, press Freeze transfers at the top of the dashboard. The agent stops at once, and you can still withdraw.</P>
    </>
  )],
  examples: ["Guide", "Examples", (
    <>
      <Part title="A team that pays for services on Base">
        <P>
          The team keeps 5,000 USDC on Stellar and pays its bills from a wallet on Base. The agent acts below 50 USDC and
          fills the wallet up to 100. With a daily limit of 250, a mistake or a stolen agent key can cost 250 USDC in a day, not 5,000.
        </P>
      </Part>
      <Part title="Someone who saves in USDC and spends a little">
        <P>
          Savings stay on Stellar behind the owner key. A small amount sits on Base for daily use. When it is spent, one
          click on Yes, record it makes room for the next refill.
        </P>
      </Part>
      <Part title="A bot that needs gas money but not your keys">
        <P>
          A trading or minting bot spends from the Base wallet. It never sees the treasury. If the bot is hacked, freeze
          transfers and the loss ends at what the wallet held.
        </P>
      </Part>
    </>
  )],
  developers: ["Developers", "Run it yourself", (
    <>
      <P>
        Tyche is open source under the MIT license: <Link href={REPO} isExternalLink hasUnderline>the code is on GitHub</Link>.
        You need macOS or Linux with Docker, Node.js 24.7, Rust 1.91 and Stellar CLI 30.
      </P>
      <Code label="Terminal">{`git clone ${REPO}.git\ncd Stellar\nnpm run demo`}</Code>
      <P>
        This starts a local Stellar network, a local copy of Base Sepolia and the app on <C>http://127.0.0.1:4000</C>. To use testnet instead, copy{" "}
        <C>.env.example</C> to <C>.env.local</C> and set <C>STELLAR_NETWORK=testnet</C>. Keep <C>HOST</C> at{" "}
        <C>127.0.0.1</C>: the server has no login, so don't put it on the internet as it is.
      </P>
      <Facts head={["Folder", "What is in it"]} rows={[
        [<C>smart-contract/</C>, "The treasury contract in Rust, with its tests."],
        [<C>backend/</C>, "The agent and the API below, in TypeScript."],
        [<C>frontend/</C>, "The landing page, the dashboard and these pages."],
      ]} />
      <Part title="Contracts on testnet">
        <P>Circle runs these two. The treasury only talks to them.</P>
        <Facts head={["Contract", "Address"]} rows={[
          ["USDC on Stellar", <C>CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA</C>],
          ["Circle's bridge (CCTP)", <C>CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP</C>],
          ["USDC on Base Sepolia", <C>0x036CbD53842c5426634e7929541eC2318f3dCF7e</C>],
        ]} />
      </Part>
    </>
  )],
  contract: ["Developers", "The contract", (
    <>
      <P>
        Owner and agent sign with ML-DSA-65, a signature scheme that is meant to hold against quantum computers. The
        contract stores only the SHA-256 hash of each public key and checks signatures itself.
      </P>
      <Facts head={["Function", "Who may call it, and what it does"]} rows={[
        [<C>bridge(transfer, signature)</C>, "Agent. Sends USDC to an approved wallet through Circle, inside every limit."],
        [<C>set_policy(policy)</C>, "Owner. Sets the limits per transfer, per day and outside at once, and the highest bridge fee."],
        [<C>set_destination(domain, recipient, approved)</C>, "Owner. Approves a wallet on another chain, or takes the approval back."],
        [<C>set_frozen(frozen)</C>, "Owner. Stops or allows every agent transfer."],
        [<C>freeze(valid_until, signature)</C>, "Agent. Stops its own transfers when someone else uses its key. Only the owner can undo it."],
        [<C>record_return(total)</C>, "Owner. Records how much was spent or sent back, as a total since the start. It can't go down."],
        [<C>set_agent(agent)</C>, "Owner. Gives the agent another key."],
        [<C>set_owner(public_key, proof)</C>, "Owner. Moves control to a new owner key, which has to sign too."],
        [<C>status()</C>, "Anyone. Returns the key hashes, limits and usage."],
        [<C>is_approved(domain, recipient)</C>, "Anyone. Tells whether a wallet is approved."],
      ]} />
      <P>To withdraw, the owner signs a normal <C>transfer</C> on the USDC contract with the treasury as the sender.</P>
    </>
  )],
  api: ["Developers", "API reference", (
    <>
      <P>
        The dashboard uses this same API. It speaks JSON and needs no API key: reading is open to whoever can reach the
        server, and every change needs the owner's signature. Amounts are strings in units of 0.0000001 USDC, so{" "}
        <C>"10000000"</C> is 1 USDC.
      </P>
      <Endpoint method="GET" path="/api/state">
        <P>Everything about the treasury right now. Before a treasury exists, <C>treasury</C>, <C>status</C> and <C>balance</C> are missing.</P>
        <Code label="Request">{`curl ${here}/api/state`}</Code>
        <Code label="Answer, shortened">{`{
  "network": "testnet",
  "treasury": "C…",
  "balance": "5000000000",
  "remote": "600000000",
  "approved": true,
  "status": {
    "frozen": false,
    "policy": { "per_transfer": "1000000000", "per_day": "2500000000", "max_exposure": "4000000000" },
    "usage": { "sent_today": "1000000000", "exposure": "1000000000", "returned": "0" }
  },
  "transfers": [{ "hash": "…", "amount": "1000000000", "status": "arrived", "at": 1798000000000 }]
}`}</Code>
        <Facts head={["Field", "What it holds"]} rows={[
          [<C>balance</C>, "USDC in the treasury."],
          [<C>remote</C>, "USDC in the Base wallet, or null when Base can't be read."],
          [<C>transfers</C>, "The last 20 refills. The status is sending, burned (it left Stellar), undelivered (Circle did not pass it on), arrived or failed."],
          [<C>onTheWay</C>, "USDC that left Stellar, or may have, and is not on Base yet."],
          [<C>oldWallets</C>, "Earlier Base wallets that the treasury would still pay."],
          [<C>request</C>, "What the signer app was last asked to sign, and the answer once there is one."],
          [<C>thought</C>, "Why the agent did or did not act last time, in one sentence."],
        ]} />
      </Endpoint>
      <Endpoint method="GET" path="/api/money">
        <P>USDC that went in or out, read from the network's own events. <C>since</C> is where the history starts, because Stellar's servers forget events after about a week.</P>
        <Code label="Answer, shortened">{`{
  "since": 1797401284000,
  "balance": "5000000000",
  "list": [{ "hash": "…", "at": 1797500000000, "amount": "5000000000", "out": false, "other": "G…", "refill": false }]
}`}</Code>
      </Endpoint>
      <Endpoint method="GET" path="/api/rates">
        <P>What one US dollar is worth in other currencies, from the European Central Bank. The answer is <C>null</C> until the server has a rate.</P>
        <Code label="Answer, shortened">{`{ "date": "2026-12-22", "rates": { "EUR": 0.93545, "IDR": 18430 } }`}</Code>
      </Endpoint>
      <Endpoint method="POST" path="/api/setup">
        <P>Creates the treasury. <C>owner</C> is the ML-DSA-65 public key in hex, 1,952 bytes long. This works once: after that the server answers 409.</P>
        <Code label="Body">{`{ "owner": "<public key in hex>" }`}</Code>
      </Endpoint>
      <Endpoint method="POST" path="/api/owner">
        <P>
          Sends a call that the owner already signed, and pays the network fee for it. Both fields are XDR in base64. The
          server relays only owner functions and USDC withdrawals from this treasury. When the same withdrawal was sent
          before, it answers 409 once and says how that ended, so that nobody pays twice by accident.
        </P>
        <Code label="Body">{`{ "call": "<InvokeContractArgs>", "auth": "<SorobanAuthorizationEntry>" }`}</Code>
        <P>
          The helpers in <C>backend/src/treasury.ts</C> build and sign both. A signature is good for about five minutes.
        </P>
        <Code label="TypeScript">{`import { calls, invokeArgs, keyFromSeed, signCall } from "./backend/src/treasury.ts";

const state = await (await fetch("${here}/api/state")).json();
const call = calls.setFrozen(state.treasury, true);
const auth = await signCall(keyFromSeed(ownerSeed), state.treasury, call, state);

await fetch("${here}/api/owner", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") }),
});`}</Code>
      </Endpoint>
      <Endpoint method="POST" path="/api/request">
        <P>Leaves a call for the owner's signer app, which shows it and signs only after a yes. The answer appears as <C>request</C> in the state.</P>
        <Code label="Body">{`{ "call": "<InvokeContractArgs>" }`}</Code>
      </Endpoint>
      <Endpoint method="POST" path="/api/agent-key">
        <P>Prepares a new agent key and returns its hash. It works only after the owner signs <C>set_agent</C> with that hash.</P>
        <Code label="Answer">{`{ "agent": "<hash in hex>" }`}</Code>
      </Endpoint>
    </>
  )],
  errors: ["Developers", "Errors", (
    <>
      <P>Every error answer has one field, <C>error</C>. With status 422 the contract refused the call, and the text is one of these names:</P>
      <Facts head={["Name", "What happened"]} rows={[
        [<C>UnknownSigner</C>, "This key may not sign for that."],
        [<C>StaleTransfer</C>, "The signature was used before, or it has expired."],
        [<C>Frozen</C>, "Transfers are frozen."],
        [<C>InvalidAmount</C>, "The amount or total makes no sense, for example more than what went out."],
        [<C>DestinationNotApproved</C>, "The owner never approved this wallet."],
        [<C>FeeTooHigh</C>, "The bridge asks for more than the owner allows."],
        [<C>OverTransferLimit</C>, "More than one transfer may move."],
        [<C>OverDailyLimit</C>, "More than one day may move."],
        [<C>OverExposureLimit</C>, "Too much money would be outside."],
        [<C>InvalidPolicy</C>, "A limit is negative."],
        [<C>KeysMustDiffer</C>, "The agent and the owner need different keys."],
        [<C>InvalidSignature</C>, "The signature does not match."],
      ]} />
      <Facts head={["Status", "What it means"]} rows={[
        ["400, 413, 415", "The request is not right: bad JSON, too large, or not sent as application/json."],
        ["409", "There is no treasury yet, there is one already, or this withdrawal was sent before."],
        ["421", "The server was reached under a name it does not know."],
        ["500", "Something broke on the server. Its log says what."],
      ]} />
    </>
  )],
};
type Name = keyof typeof PARTS;

// ---------- the page ----------

/** The last heading above the upper part of the window. */
function useCurrent(): Name {
  const [name, setName] = useState<Name>("start");
  useEffect(() => {
    const look = () => {
      const names = Object.keys(PARTS);
      const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
      setName(atEnd ? names.at(-1)! : names.findLast((id) => document.getElementById(id)!.getBoundingClientRect().top < innerHeight / 3) ?? names[0]);
    };
    look();
    addEventListener("scroll", look, { passive: true });
    return () => removeEventListener("scroll", look);
  }, []);
  return name;
}

function Docs() {
  const now = useCurrent();
  // The headings exist only after the first drawing, too late for the browser's own jump.
  useEffect(() => document.getElementById(location.hash.slice(1))?.scrollIntoView(), []);
  const menu = (group: string) => Object.entries(PARTS).filter(([, [of]]) => of === group).map(([id, [, title]]) => (
    <SideNavItem key={id} label={title} href={`#${id}`} isSelected={id === now} size="lg" />
  ));
  return (
    <AppShell
      height="auto"
      contentPadding={0}
      sideNav={
        <SideNav header={<SideNavHeading heading="Tyche" headingHref="/" icon={<img src="/icon.svg" alt="" width="32" height="32" />} />}>
          <SideNavSection title="Dashboard" isHeaderHidden>
            <SideNavItem label="Back to dashboard" icon={ArrowLeft} href="/dashboard" size="lg" />
          </SideNavSection>
          <SideNavSection title="Guide">{menu("Guide")}</SideNavSection>
          <SideNavSection title="Developers">{menu("Developers")}</SideNavSection>
        </SideNav>
      }
    >
      <div className="page docs">
        <Heading level={1}>Documentation</Heading>
        {Object.entries(PARTS).map(([id, [, title, body]]) => (
          <section key={id} id={id}>
            <VStack gap={5}><Heading level={2} type="display-3">{title}</Heading>{body}</VStack>
          </section>
        ))}
      </div>
    </AppShell>
  );
}

createRoot(document.getElementById("root")!).render(
  <Theme theme={tycheTheme} mode="dark"><LayerProvider><Docs /></LayerProvider></Theme>,
);
