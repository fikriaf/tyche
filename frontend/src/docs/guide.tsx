// The guide: for people who use Tyche, without a word of code.
import { lazy, Suspense } from "react";
import { Crash } from "../crash.tsx";
import { Banner } from "@astryxdesign/core/Banner";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { ArrowLeftRight, Landmark, ShieldCheck, Wallet } from "lucide-react";
import { A, C, Facts, HERE, P, REPO, Way, type Page } from "./pieces.tsx";

// It brings the signing code with it, so it loads only on the page that shows it.
const Refill = lazy(() => import("./refill.tsx"));

export const guide: Record<string, Page> = {
  start: {
    group: "Guide",
    title: "What Tyche does",
    about: "Your USDC stays in a treasury on Stellar. Small wallets on other chains, such as Base, get topped up from it, inside limits you set.",
    parts: [
      { id: "how", title: "How a refill moves", body: (
        <>
          <Way label="The way of a refill" stops={[
            { icon: Landmark, name: "Your treasury", text: "Holds the savings. Only your owner key can withdraw.", side: "safe" },
            { icon: ShieldCheck, name: "The contract checks", text: "Limits, the approved wallet and the agent's signature.", side: "safe" },
            { icon: ArrowLeftRight, name: "Circle moves it", text: "USDC is destroyed on Stellar and made again on the chain of your wallet.", side: "out" },
            { icon: Wallet, name: "Your wallet", text: "Ready to spend. As safe as that wallet is.", side: "out" },
          ]} />
          <P>
            An agent watches your wallet on Base, or several on different chains, and asks for a refill when one runs low. It can only ask. The contract on
            Stellar decides, and it says no to anything over your limits.
          </P>
        </>
      ) },
      { id: "words", title: "Four words to know", body: (
        <Facts head={["Word", "What it means"]} rows={[
          ["Treasury", "A contract on Stellar that holds your USDC. It has its own address, like a wallet."],
          ["Owner key", "The key that controls everything. It belongs in the signer app on your computer. For a demo it can live in your browser instead."],
          ["Agent", "The program that sends refills. It has its own key, which can't withdraw, change limits or pick another wallet. If someone else uses that key, the agent freezes transfers."],
          ["Outside", "Money that left Stellar and is not recorded as spent yet. Refills stop when too much is outside."],
        ]} />
      ) },
      { id: "test", title: "It runs on test money", body: (
        <Banner status="info" title="Don't put real money in it" description="Tyche runs on test networks, and no professional has audited the contract. The USDC you see is worth nothing." />
      ) },
    ],
  },

  first: {
    group: "Guide",
    title: "First steps",
    about: "From an empty page to the first refill.",
    parts: [
      { id: "setup", title: "Set up your treasury", body: (
        <ol className="steps">
          <li><strong>Sign up.</strong> Open the <A href="/dashboard">dashboard</A> and enter the setup code that the server printed in its terminal or log. Pick a name and a password. To share a server, set up a <A href="#run/team">team</A>.</li>
          <li><strong>Make your owner key.</strong> Open the <A href="#run/signer">signer app</A> and press Create a key. Write down the recovery code it shows. Nobody can make a new one for you.</li>
          <li><strong>Create the treasury.</strong> Connect the signer app to <C>{HERE}</C>, with the name and password from the first step. That takes about half a minute.</li>
          <li><strong>Approve your wallets.</strong> The <A href="/dashboard">dashboard</A> shows each address and its chain. Compare them with your own, press Approve this wallet, then sign it in the app.</li>
          <li><strong>Add USDC.</strong> Send it to the treasury address, or scan the code with your Stellar wallet. On testnet you get free test USDC from <A href="https://faucet.circle.com">Circle's faucet</A>.</li>
        </ol>
      ) },
      { id: "browser", title: "Only want to look around?", body: (
        <P>
          Skip the app. Press Create with a key in this browser on the dashboard, and keep the file that downloads. It is
          quicker, but whoever controls the page could take that key, so use it for demos only.
        </P>
      ) },
      { id: "after", title: "What happens next", body: (
        <P>
          The agent looks at your wallets every few seconds. When one holds less than 50 USDC, the first refill
          leaves. You can follow it on the overview, and Money flow shows where every USDC came from and went.
        </P>
      ) },
      { id: "good", title: "Two things to do on the first day", body: (
        <ul className="points">
          <li>Open Rules and set the limits to amounts you could live with losing. <A href="#limits">How limits work</A> explains each one.</li>
          <li>If your key is in the browser, open Settings and set a password for it. <A href="#safety">Keep your key safe</A> says what it protects.</li>
        </ul>
      ) },
    ],
  },

  limits: {
    group: "Guide",
    title: "How limits work",
    about: "The contract checks every refill against your limits. Neither the agent nor the server can go around them.",
    parts: [
      { id: "rule", title: "When a refill leaves", body: (
        <P>
          The agent acts when a wallet drops below 50 USDC and fills it up to 100. Whoever runs the server can
          change those two numbers, for each chain. Money already on its way counts as arrived, so it never sends the same refill twice.
        </P>
      ) },
      { id: "three", title: "The limits you set in Rules", body: (
        <>
          <Facts head={["Limit", "Starts at", "What it does"]} rows={[
            ["Per transfer", "100 USDC", "The most that one refill can move."],
            ["Per day", "250 USDC", "The most that can leave in a day. The day starts at midnight UTC."],
            ["Outside at once", "400 USDC", "The most that can be off Stellar and not recorded as spent."],
          ]} />
          <P>
            A refill just before midnight UTC and one just after count for different days. Together they can move up to
            twice the daily limit. Your own withdrawals have no limit.
          </P>
          <P>
            All your wallets share these limits. When they don't cover every wallet that runs low, the agent divides what
            is left and starts with the emptiest one.
          </P>
        </>
      ) },
      { id: "try", title: "Try your own numbers", body: (
        <>
          <P>This is the agent's real rule, with the limits above and a bridge fee of 0.20 USDC.</P>
          <Crash><Suspense fallback={<Skeleton height={220} />}><Refill /></Suspense></Crash>
        </>
      ) },
      { id: "record", title: "Why you record spending", body: (
        <P>
          Stellar can't see what happens on other chains. When you spend there, the contract still counts that money as outside.
          The dashboard notices and asks if it was you. Press Review spending, check the amount and record it, and there is room
          for new refills. Recording moves no money. If it wasn't you, press Freeze transfers instead.
        </P>
      ) },
      { id: "stopped", title: "When refills stop", body: (
        <Facts head={["Reason", "What to do"]} rows={[
          ["Transfers are frozen", "Press Unfreeze transfers when you are ready."],
          ["Someone else used the agent's key", <>The agent froze transfers by itself. See <A href="#safety/wrong">If something looks wrong</A>.</>],
          ["Circle did not deliver a refill", <>The money is not lost, but someone has to finish the transfer on the other chain. The <A href={`${REPO}#known-limits`}>README</A> says how.</>],
          ["A wallet is not approved", "Approve it in Rules."],
          ["A chain can't be read", "Wait. Wallets on other chains still get their refills."],
          ["A Solana wallet has no USDC token account", "Open one with your Solana wallet, for example by receiving some USDC there. The agent sends nothing before that."],
          ["The treasury is almost empty", "Add USDC."],
          ["The daily limit is reached", "Wait until midnight UTC, or raise the limit in Rules."],
          ["Too much is outside", "Record what you spent, or raise the limit in Rules."],
          ["The bridge fee is too high", "Wait. The agent tries again by itself."],
          ["The bridge fee is unavailable", "Wait. Circle did not tell what the bridge costs, so nothing is sent. The agent tries again by itself."],
        ]} />
      ) },
    ],
  },

  safety: {
    group: "Guide",
    title: "Keep your key safe",
    about: "Whoever holds the owner key controls the money. Tyche has no copy of it and no way to reset it. Signing in does not replace it.",
    parts: [
      { id: "app", title: "The signer app is the safest place", body: (
        <>
          <P>
            It keeps the key in the macOS Keychain or the Windows Credential Manager. The dashboard only asks. The app
            shows in plain words what you would sign, and signs when you say yes. A tampered page can't take a key that it
            never sees.
          </P>
          <P>
            Read the text in the app before you press Sign it. If you didn't ask for it, press Reject. The recovery code
            brings the key back on another computer, so keep it on paper and show it to nobody.
          </P>
        </>
      ) },
      { id: "backup", title: "The backup file of a browser key", body: (
        <>
          <P>
            <C>treasury-owner-key.json</C> is the key itself, without a password. Treat it like cash. You can download it
            again from Profile for as long as the key is in your browser. To move to the signer app, paste the file's text
            there.
          </P>
          <P>To use another browser or computer, open the dashboard there and choose the file under Profile, Use a key backup.</P>
        </>
      ) },
      { id: "password", title: "A password for the key", body: (
        <>
          <P>
            Settings can encrypt the key in your browser. After that, moving money takes this browser and your password.
            The key locks again when you reload the page or leave it for 15 minutes.
          </P>
          <P>
            It helps when someone gets to your computer or copies your browser's data. It does not protect the backup
            file, and it can't help if the page itself was tampered with, because that page sees the password too.
          </P>
        </>
      ) },
      { id: "wrong", title: "If something looks wrong", body: (
        <Facts head={["What happened", "What to do"]} rows={[
          ["Money left one of your wallets and it wasn't you", "Press Freeze transfers. No more refills go there, and the treasury stays yours."],
          ["The dashboard says someone else used the agent's key", "Transfers are frozen already. Find out how they got into the server and clean it. Then press Change the agent's key, and unfreeze after that."],
          ["Someone may have your owner key, backup file or recovery code", "Press Freeze transfers, then withdraw everything to a wallet with another key now. Freezing alone doesn't stop someone who holds the owner key."],
          ["You can't sign in and need to stop the agent", "Press Freeze transfers in the signer app. It needs no password."],
          ["You forgot the password you sign in with", <>Whoever runs the server can <A href="#run/password">reset it</A>. The treasury stays as it is.</>],
          ["You lost the computer or forgot the key's password", "Put the recovery code into the signer app on another computer, or use the backup file on the Profile page."],
          ["You lost the code and the file too", "If the key is still in the app or open in a browser, save it again right away. If it isn't, nobody can get the money out."],
        ]} />
      ) },
      { id: "quantum", title: "Why the key is quantum-safe", body: (
        <P>
          Most wallets sign in a way that a large quantum computer could break one day. The treasury only accepts
          ML-DSA-65, a signature standard made to hold against them. That protection ends at Stellar: money on another chain is
          as safe as the wallet that holds it, which is why the limit for money outside exists.
        </P>
      ) },
    ],
  },

  examples: {
    group: "Guide",
    title: "Use cases",
    about: "Three ways to use a treasury with a small wallet beside it, with limits to start from.",
    parts: [
      { id: "team", title: "A team that pays for services on Base", body: (
        <>
          <P>
            The team keeps 5,000 USDC on Stellar and pays hosting and tools from Base. One person holds the owner key in
            the signer app. The others sign in as a <A href="#run/team">team</A>. Admins can ask for changes, viewers only look, and nothing
            happens until the owner signs.
          </P>
          <Facts head={["Limit", "Set to", "Why"]} rows={[
            ["Per transfer", "100", "Covers the biggest single bill."],
            ["Per day", "250", "Two or three refills on a busy day."],
            ["Outside at once", "400", "The most the team could lose on Base before somebody looks."],
          ]} />
        </>
      ) },
      { id: "saver", title: "Someone who saves in USDC and spends a little", body: (
        <>
          <P>
            Savings stay behind the owner key. A little sits on Base for daily use. Once a week they record what
            they spent, which makes room for the next refill, and the overview shows the total in rupiah or another currency.
          </P>
          <Facts head={["Limit", "Set to", "Why"]} rows={[
            ["Per transfer", "50", "Small top-ups."],
            ["Per day", "50", "One refill a day."],
            ["Outside at once", "100", "A lost phone costs no more than this."],
          ]} />
        </>
      ) },
      { id: "bot", title: "A bot that needs money but not your keys", body: (
        <>
          <P>
            A trading or minting bot spends from the Base wallet and never sees the treasury. If the bot is hacked, press
            Freeze transfers. What the wallet held is gone, and the rest stays on Stellar.
          </P>
          <Facts head={["Limit", "Set to", "Why"]} rows={[
            ["Per transfer", "100", "Enough for a few hours of work."],
            ["Per day", "200", "A bot that burns money faster than this has a problem."],
            ["Outside at once", "200", "Refills stop until a person has looked at the spending."],
          ]} />
          <P>A script can warn you when that happens: see <A href="#scripts/watch">Watch a treasury</A>.</P>
        </>
      ) },
    ],
  },

  questions: {
    group: "Guide",
    title: "Common questions",
    about: "Short answers. The chat in the corner of the dashboard can answer questions about your own treasury.",
    parts: [
      { id: "steal", title: "Can the agent take my money?", body: (
        <P>
          No. Its key can only ask for a transfer to a wallet you approved, inside your limits. Someone who steals that
          key could send refills you didn't need, but only to your own wallet. The agent notices transfers that it didn't make
          and freezes the rest.
        </P>
      ) },
      { id: "purse", title: "Can the agent buy things on the web?", body: (
        <P>
          Only if you open the agent's purse, a second contract next to your treasury. You put a little USDC in it, choose
          whom the agent may pay, and set a limit per payment and per day. The most the agent can lose is what is in the
          purse. The services have to take payments with a standard called x402. We have only tried this on a local network.
        </P>
      ) },
      { id: "back", title: "Can I bring money back from another chain?", body: (
        <P>
          The app has no button for it yet. If you send USDC back to the treasury address yourself, record it under Move
          funds so it no longer counts as outside.
        </P>
      ) },
      { id: "fail", title: "Why did my withdrawal fail for lack of money?", body: (
        <P>A refill probably left first, so the balance was smaller than what you asked for. Press Full balance to send whatever is there.</P>
      ) },
      { id: "twice", title: "Why does it say my withdrawal was already sent?", body: (
        <P>
          Because exactly the same one was sent before. The server tells you how that ended and sends nothing, so you
          don't pay twice by accident. If you do want to pay it once more, do it again.
        </P>
      ) },
      { id: "circle", title: "Can Circle stop my money?", body: (
        <P>
          Yes. Circle issues USDC and can freeze any balance, a treasury's too. While it is frozen nobody can move it,
          and no key of yours changes that. Circle can also pause its bridge. You can still withdraw on Stellar then.
        </P>
      ) },
      { id: "people", title: "Can several people use one treasury?", body: (
        <P>
          Yes, with a <A href="#run/team">team</A>: admins can ask for changes and viewers only look. A treasury still has one
          owner key, and only the owner signs. The Access page shows what each role may do.
        </P>
      ) },
      { id: "data", title: "What does Tyche know about me?", body: (
        <P>
          Your name or email address, your role and a scrambled form of your password are on the server, or in Supabase
          for a team. An admin can delete you there. Supabase's own log may keep the email address. The server writes down who
          changed what, and the IP address of someone who guesses passwords. Your profile's name, line about you, photo, links and
          settings stay in your browser. The treasury's address, payments and limits are on a public network, where
          everyone can read them and nobody can delete them. There are no analytics. If an AI model is set up, it only
          gets amounts. <A href={`${REPO}/blob/main/document/privacy.md`}>The full list</A> says who else gets what.
        </P>
      ) },
      { id: "email", title: "Can I get an email when something happens?", body: (
        <P>Not yet. Settings has browser alerts, which work while the dashboard is open in a tab.</P>
      ) },
    ],
  },
};
