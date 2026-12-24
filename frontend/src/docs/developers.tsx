// The developer portal: running a server, signing calls and ready-made scripts.
import { Banner } from "@astryxdesign/core/Banner";
import { ArrowLeftRight, KeyRound, Landmark, Server, Wallet } from "lucide-react";
import alone from "../../../examples/alone.ts?raw";
import owner from "../../../examples/owner.ts?raw";
import session from "../../../examples/session.ts?raw";
import table from "../../../examples/export.ts?raw";
import watch from "../../../examples/watch.ts?raw";
import { CHAINS } from "../../../backend/src/chains.ts";
import { both } from "../news.ts";
import { A, C, Code, Facts, HERE, P, REPO, Request, SignIn, Way, type Page } from "./pieces.tsx";

export const developers: Record<string, Page> = {
  developers: {
    group: "Developers",
    title: "Developer portal",
    about: "The dashboard uses an open API and a public contract. Your code can use the same two.",
    parts: [
      { id: "pieces", title: "How the pieces fit", body: (
        <>
          <Way label="From the owner key to your wallet" stops={[
            { icon: KeyRound, name: "Owner key", text: "In the signer app or your script. Signs what the owner wants.", side: "safe" },
            { icon: Server, name: "Server", text: "Runs the agent and the API. Pays network fees.", side: "safe" },
            { icon: Landmark, name: "Treasury contract", text: "Holds the USDC and checks every signature and limit.", side: "safe" },
            { icon: ArrowLeftRight, name: "Circle's bridge", text: "Burns USDC on Stellar, mints it on the other chain.", side: "out" },
            { icon: Wallet, name: "Your wallet", text: "An ordinary wallet on Base, Ethereum or another chain.", side: "out" },
          ]} />
          <P>
            The server holds the agent's key, and that key only works inside the contract's limits. The account that pays
            the network fees has no rights in the treasury.
          </P>
        </>
      ) },
      { id: "first", title: "Your first request", body: (
        <>
          <P>Reading needs no key, but you have to sign in, with the name and password of the dashboard:</P>
          <SignIn />
          <P>Then ask the server you are on right now:</P>
          <Request path="/api/state" />
          <P>The <A href="#api/state">API reference</A> explains every field, and you can send the request from there.</P>
        </>
      ) },
      { id: "build", title: "What you can build", body: (
        <Facts head={["Idea", "Start here"]} rows={[
          ["A warning when refills stop", <A href="#scripts/watch">Watch a treasury</A>],
          ["A table of payments for your bookkeeping", <A href="#scripts/export">Export payments</A>],
          ["A freeze button in your own tools", <A href="#scripts/owner">Act as the owner</A>],
          ["Your own dashboard or phone app", <A href="#api">API reference</A>],
          ["Another agent for the same contract", <A href="#contract/bridge">What the agent signs</A>],
        ]} />
      ) },
      { id: "works", title: "What works today", body: (
        <>
          <Facts head={["Part", "State"]} rows={[
            ["Contract, agent and API", "Work on a local network that runs Circle's own contracts."],
            ["Circle's bridge on testnet", "The contract has sent 10 USDC to Base through the live bridge. The agent hasn't done that by itself there yet."],
            ["Other chains", "Base and Ethereum work on the local network, Solana in a test with Circle's own programs. Avalanche, Optimism, Arbitrum, Polygon and Arc are set up, but we have sent nothing there yet."],
            ["Signer app", "Works on macOS. Nobody has tried the Windows build yet."],
            ["Automatic freeze", "Works on a local network, 2 to 6 seconds after a theft with the agent's key."],
            ["AI that picks the amount", "Optional. Without a model key, or when the model fails, a fixed rule picks it."],
            ["Sign in", "One account per server, with a password or the owner key."],
            ["Email, several accounts, several owners", "Not built."],
            ["Mainnet", "Not supported. The contract has had no professional audit."],
          ]} />
          <P>
            Tyche is open source under the MIT license. Questions and bugs are welcome <A href={`${REPO}/issues`}>on GitHub</A>.
          </P>
        </>
      ) },
      { id: "careful", title: "Know before you build", body: (
        <ul className="points">
          <li>Someone who takes over the server can change the dashboard's page and steal an owner key that is in the browser. The signer app and a script on your own computer don't have that problem.</li>
          <li>An owner signature is good for about five minutes, even if sending it failed. Anyone who has it can still send it, but only once.</li>
          <li>A refill can leave right before a withdrawal and make it fail if too little is left. To take everything out, use <C>withdrawAll</C>, which can't fail that way.</li>
          <li>The contract can't see other chains. The limit for money outside is only right if the owner records spending honestly.</li>
        </ul>
      ) },
    ],
  },

  run: {
    group: "Developers",
    title: "Run it yourself",
    about: "One command starts a local Stellar network, private copies of Base and Ethereum, the agent and the app.",
    parts: [
      { id: "docker", title: "With Docker only", body: (
        <>
          <P>Docker builds everything and runs it. The first start downloads several gigabytes.</P>
          <Code label="Terminal">{`git clone ${REPO}.git\ncd tyche\ndocker compose up --build`}</Code>
          <P>
            Then open <C>http://127.0.0.1:4000/dashboard</C> and sign up with the setup code that the server printed.{" "}
            <C>docker compose logs app</C> shows it again. If port 4000 is taken, put <C>PORT=4001</C> in front. To start
            over, run <C>docker compose down</C>.
          </P>
        </>
      ) },
      { id: "need", title: "What you need without that", body: (
        <Facts head={["Tool", "Version"]} rows={[
          ["Computer", "macOS or Linux"],
          ["Docker", "Any, and running. It holds the local Stellar network and the copies of Base and Ethereum."],
          ["Node.js", "24.7 or newer"],
          ["Rust", "1.91 or newer"],
          ["Stellar CLI", "30"],
        ]} />
      ) },
      { id: "local", title: "Start on a local network", body: (
        <>
          <Code label="Terminal">{`git clone ${REPO}.git\ncd tyche\nnpm run demo`}</Code>
          <P>
            Open <C>http://127.0.0.1:4000/dashboard</C>, sign up with the setup code from the terminal and create the treasury, with the signer app or with a key in the
            browser. It starts with 1,000 USDC of test money. To start over, stop the server and delete{" "}
            <C>.local/local.json</C>.
          </P>
        </>
      ) },
      { id: "team", title: "Share it with a team", body: (
        <>
          <P>
            Set <C>SUPABASE_AUTH_URL</C> and <C>SUPABASE_SERVICE_KEY</C>, and Supabase Auth keeps the people who share this
            server. The code in the server's log then makes the first admin. Admins invite others on the Access page and
            hand over a link that works once. Admins can ask the owner for changes, and viewers only look. Moving money
            still takes the owner key.
          </P>
          <P>Only this server needs to reach Supabase. Give it a Supabase of its own, without sign-ups and without an address on the internet.</P>
        </>
      ) },
      { id: "password", title: "Reset the sign-in password", body: (
        <>
          <P>In a team, an admin makes a link for a new password on the Access page. With one account it takes the server's files.</P>
          <P>
            Whoever controls the server's files can do this. Stop the server, delete the account's file and start the
            server again. It prints a new setup code for signing up. The treasury, the agent and your owner key stay as
            they are, and every open session ends.
          </P>
          <Code label="Terminal">rm .local/local-account.json    # on testnet: .local/testnet-account.json</Code>
          <Code label="With Docker">{`docker compose exec app rm .local/local-account.json\ndocker compose restart app\ndocker compose logs app`}</Code>
          <P>You don't need this for an emergency: the signer app freezes transfers without the password.</P>
        </>
      ) },
      { id: "signer", title: "Build the signer app", body: (
        <>
          <P>
            The desktop app that holds the owner key. You need Rust, Node.js and, on a Mac, Xcode's command line tools. The
            first build takes about four minutes.
          </P>
          <Code label="Terminal">{`cd signer && npx --yes @tauri-apps/cli@2 build --bundles app\nopen "target/release/bundle/macos/Treasury Signer.app"`}</Code>
          <P>
            On Windows, use <C>--bundles nsis</C> to make an installer. Neither Apple nor Microsoft has signed the app, so
            build it on the computer that will use it.
          </P>
        </>
      ) },
      { id: "testnet", title: "Start on testnet", body: (
        <>
          <P>
            The demo always uses the local network. For testnet, build the contract once, copy the settings and turn them
            to testnet:
          </P>
          <Code label="Terminal">{`npm ci\nrustup target add wasm32v1-none\n(cd smart-contract && stellar contract build)\ncp .env.example .env.local`}</Code>
          <Code label=".env.local" lang="bash">{`STELLAR_NETWORK=testnet\n# your wallet on Base Sepolia\nBASE_WALLET=0x…`}</Code>
          <Code label="Terminal">npm start</Code>
          <P>The treasury starts empty there. Get test USDC for Stellar from <A href="https://faucet.circle.com">Circle's faucet</A>.</P>
        </>
      ) },
      { id: "settings", title: "Settings", body: (
        <>
          <P>They belong in <C>.env.local</C>, which git ignores. On a local network all of them are optional.</P>
          <Facts head={["Name", "What it does", "Default"]} rows={[
            [<C>STELLAR_NETWORK</C>, <><C>local</C> or <C>testnet</C>.</>, <C>local</C>],
            [<C>BASE_WALLET</C>, <>The wallet on Base that the agent tops up. The same works for {both(CHAINS.slice(1).map((c) => c.name))}, such as <C>ETHEREUM_WALLET</C>. Testnet needs at least one, and the owner still has to approve each.</>, "on the local network, addresses nobody owns on Base and Ethereum"],
            [<C>AGENT_FLOOR</C>, <>The agent acts below this many USDC. One chain can have its own, such as <C>BASE_FLOOR</C>.</>, <C>50</C>],
            [<C>AGENT_TARGET</C>, <>The agent fills a wallet up to this many USDC. One chain can have its own, such as <C>BASE_TARGET</C>.</>, <C>100</C>],
            [<C>BASE_RPC</C>, "Another server to read that chain from. Works for every chain.", "a public one"],
            [<C>AGENT_INTERVAL_MS</C>, "How often the agent looks.", <C>5000</C>],
            [<C>OPENROUTER_API_KEY</C>, "Secret. Lets an AI model pick the amount, inside the range the rule allows, and explain the books on the Overview.", "empty"],
            [<C>OPENROUTER_MODEL</C>, "Which model.", <C>deepseek/deepseek-v4.1-flash-1214</C>],
            [<C>AI_TIMEOUT_MS</C>, "How long the model may take for one amount or one text, in milliseconds.", <C>60000</C>],
            [<C>AI_MAX_RETRIES</C>, "How often a failed request to the model is repeated.", <C>1</C>],
            [<C>AI_MAX_CALLS</C>, "The most answers the model may give for one amount.", <C>8</C>],
            [<C>AI_MAX_TOKENS</C>, "The longest answer, in tokens.", <C>4000</C>],
            [<C>SUPABASE_AUTH_URL</C>, <>Where Supabase Auth is, for a <A href="#run/team">team</A>.</>, "empty"],
            [<C>SUPABASE_SERVICE_KEY</C>, "Secret. Supabase's service key.", "empty"],
            [<C>DOMAIN</C>, <>The server's name on the internet, such as <C>treasury.example.com</C>, when a proxy in front speaks https.</>, "empty"],
            [<><C>HOST</C>, <C>PORT</C></>, "Where the server listens.", <><C>127.0.0.1</C>, <C>4000</C></>],
          ]} />
          <Banner status="warning" title="Never serve it over plain http" description="On your own computer, leave HOST at 127.0.0.1. On a server, put https in front and set DOMAIN. Over plain http, others on the network could read your password." />
        </>
      ) },
      { id: "test", title: "Run the tests", body: (
        <>
          <Code label="Terminal" lang="bash">{`npm run check            # types, server and page tests\nnpm run check:contract   # the contract, with real signatures\n(cd signer && cargo test)  # the signer app`}</Code>
          <P>
            To test everything together, start the demo without signing up and run{" "}
            <C>SETUP_CODE=… node scripts/e2e-local.ts</C> in a second terminal, with the code that the demo printed. <C>node scripts/e2e-testnet.ts --new</C> tests a new
            treasury on testnet in about two minutes.
          </P>
        </>
      ) },
      { id: "folders", title: "Where things are", body: (
        <Facts head={["Folder", "What is in it"]} rows={[
          [<C>smart-contract/</C>, "The treasury contract in Rust, its tests and Circle's contracts to test against."],
          [<C>backend/</C>, "The agent, the API and the signing code."],
          [<C>frontend/</C>, "The landing page, the dashboard and these pages."],
          [<C>signer/</C>, "The desktop app that holds the owner key."],
          [<C>examples/</C>, "The scripts from Example scripts."],
          [<C>scripts/</C>, "The demo and the tests of the whole product."],
        ]} />
      ) },
    ],
  },

  sign: {
    group: "Developers",
    title: "Sign as the owner",
    about: "Your script signs a call with the owner key. The server only passes it on and pays the fee.",
    parts: [
      { id: "freeze", title: "Freeze a treasury from code", body: (
        <>
          <P>
            Run this from the folder of the repository, with your key backup beside it. The helpers in{" "}
            <C>backend/src/treasury.ts</C> build the call and sign it. The key also signs you in, so it needs no password.
          </P>
          <Code label="freeze.ts" lang="ts">{`import { readFileSync } from "node:fs";
import { calls, fromHex, invokeArgs, keyFromSeed, signCall } from "./backend/src/treasury.ts";
import { withKey } from "./examples/session.ts";

const key = keyFromSeed(fromHex(JSON.parse(readFileSync("treasury-owner-key.json", "utf8")).ownerSeed));
const session = await withKey("${HERE}", key);
const state = await (await fetch("${HERE}/api/state", { headers: session })).json();

const call = calls.setFrozen(state.treasury, true);
const auth = await signCall(key, state.treasury, call, state);

const answer = await fetch("${HERE}/api/owner", {
  method: "POST",
  headers: { "content-type": "application/json", ...session },
  body: JSON.stringify({ call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") }),
});
console.log(await answer.json());`}</Code>
          <Banner status="warning" title="The backup file is the key" description="A script that can read it can move all the money. Keep it off shared computers and out of git." />
        </>
      ) },
      { id: "calls", title: "Calls the owner can sign", body: (
        <>
          <P>Amounts are <C>bigint</C> in units of 0.0000001 USDC. The constant <C>USDC</C> in the same file is one whole USDC.</P>
          <Facts head={["Helper", "What it does"]} rows={[
            [<C>calls.setFrozen(treasury, true)</C>, <>Stops every refill. <C>false</C> allows them again.</>],
            [<C>calls.setDestination(treasury, 6, toBytes32(6, "0x…"), true)</C>, <>Approves a wallet on Base, which is <A href="#networks/domains">chain number</A> 6. <C>false</C> removes it.</>],
            [<C>calls.setPolicy(treasury, policy)</C>, "Replaces all four limits at once, so send the ones you want to keep too."],
            [<C>calls.recordReturn(treasury, total)</C>, <>Records spent money. <C>total</C> counts from the start, so signing the same total twice changes nothing.</>],
            [<C>calls.setAgent(treasury, hash)</C>, <>Gives the agent another key. The server makes one and tells you its hash: see <A href="#api/agent-key">Change the agent's key</A>.</>],
            [<C>calls.withdraw(treasury, usdc, to, amount)</C>, <>Sends USDC to a Stellar address. <C>usdc</C> is <C>status.usdc</C> from <C>/api/state</C>.</>],
            [<C>calls.withdrawAll(treasury, to)</C>, "Sends all the USDC that is there when it lands. Signed again, it also sends what came in since."],
          ]} />
        </>
      ) },
      { id: "bytes", title: "Sign in another language", body: (
        <>
          <P>You need a Stellar SDK and a library for ML-DSA-65 (FIPS 204) that accepts a context string.</P>
          <ol className="steps">
            <li>Build the contract call and a <C>SorobanAuthorizationEntry</C> for it. The credentials, of the kind <C>sorobanCredentialsAddressV2</C>, name the treasury, a random nonce and the last ledger it is good for. Our helper uses the current ledger plus 60, about five minutes. For a withdrawal the server takes 120 at most.</li>
            <li>Take the SHA-256 hash of the entry's authorization preimage, as for any Stellar account.</li>
            <li>Add the treasury's address after the hash, as an XDR <C>ScVal</C>.</li>
            <li>Sign those bytes with ML-DSA-65 and the context <C>quantum-safe-treasury-v1/auth</C>.</li>
            <li>Put a map with <C>public_key</C> (1,952 bytes) and <C>signature</C> (3,309 bytes) into the entry as the signature.</li>
          </ol>
          <P>
            The public key comes from the 32-byte seed in the backup file, through ML-DSA-65 key generation. The contract
            compares its SHA-256 hash with <C>status.owner</C>.
          </P>
        </>
      ) },
      { id: "failed", title: "When sending fails", body: (
        <>
          <P>
            An answer with status 422 means the contract refused, and nothing changed. After a timeout or status 500 the
            call may still go through until its signature expires. Read <C>/api/state</C> before you sign it again.
          </P>
          <P>
            Withdrawals are the one call that does harm twice. If exactly the same one went through before, the server
            answers 409 once, says so and sends nothing. Sign it again only if you want to pay again.
          </P>
        </>
      ) },
    ],
  },

  scripts: {
    group: "Developers",
    title: "Example scripts",
    about: "Three small programs from the examples folder. Copy them, change them, use them as you like.",
    parts: [
      { id: "ready", title: "Before you start", body: (
        <>
          <P>Get the code and its packages. Node.js 24.7 runs TypeScript as it is, so there is nothing to build.</P>
          <Code label="Terminal">{`git clone ${REPO}.git\ncd tyche\nnpm ci`}</Code>
          <P>
            The scripts talk to <C>http://127.0.0.1:4000</C>. Set <C>TYCHE_URL</C> if your server is somewhere else.
          </P>
          <P>
            All three sign in with this helper. The two that only read take the name and password of the dashboard from{" "}
            <C>TYCHE_NAME</C> and <C>TYCHE_PASSWORD</C>, so that you never give them the owner key.
          </P>
          <Code label="examples/session.ts" lang="ts">{session.trimEnd()}</Code>
        </>
      ) },
      { id: "watch", title: "Watch a treasury", body: (
        <>
          <P>Prints each refill as it moves and tells you why the agent acts or waits. Send the lines to Telegram or Slack instead, and you have a warning system.</P>
          <Code label="Terminal">TYCHE_NAME=… TYCHE_PASSWORD=… node examples/watch.ts</Code>
          <Code label="examples/watch.ts" lang="ts">{watch.trimEnd()}</Code>
        </>
      ) },
      { id: "export", title: "Export payments", body: (
        <>
          <P>Saves deposits, refills and withdrawals as a CSV file that Excel and Google Sheets open. The network forgets payments after about a week, and the server keeps the ones it has seen.</P>
          <Code label="Terminal">TYCHE_NAME=… TYCHE_PASSWORD=… node examples/export.ts payments.csv</Code>
          <Code label="examples/export.ts" lang="ts">{table.trimEnd()}</Code>
        </>
      ) },
      { id: "owner", title: "Act as the owner", body: (
        <>
          <P>Freezing, limits, recorded spending and withdrawals as one command each. This one signs with your key backup, so read it before you run it. It can't use a key that is in the signer app.</P>
          <Code label="Terminal">{`node examples/owner.ts treasury-owner-key.json freeze
node examples/owner.ts treasury-owner-key.json limits 100 250 400
node examples/owner.ts treasury-owner-key.json withdraw 25.5 G…`}</Code>
          <Code label="examples/owner.ts" lang="ts">{owner.trimEnd()}</Code>
          <P>When the server is gone, this one freezes the treasury or takes all the money out. It needs the owner key and the treasury's address, and asks Stellar directly.</P>
          <Code label="Terminal">node examples/alone.ts treasury-owner-key.json C… withdraw-all G…</Code>
          <Code label="examples/alone.ts" lang="ts">{alone.trimEnd()}</Code>
        </>
      ) },
    ],
  },
};
