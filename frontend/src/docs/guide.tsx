// The guide: for people who use Tyche, without a word of code.
import { lazy, Suspense } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { ArrowLeftRight, Landmark, ShieldCheck, Wallet } from "lucide-react";
import { A, C, Facts, P, Way, type Page } from "./pieces.tsx";

// It brings the signing code with it, so it loads only on the page that shows it.
const Refill = lazy(() => import("./refill.tsx"));

export const guide: Record<string, Page> = {
  start: {
    group: "Guide",
    title: "What Tyche does",
    about: "Your USDC stays in a treasury on Stellar. A small wallet on Base gets topped up from it, inside limits you set.",
    parts: [
      { id: "how", title: "How a refill moves", body: (
        <>
          <Way label="The way of a refill" stops={[
            { icon: Landmark, name: "Your treasury", text: "Holds the savings. Only your owner key can withdraw.", side: "safe" },
            { icon: ShieldCheck, name: "The contract checks", text: "Limits, the approved wallet and the agent's signature.", side: "safe" },
            { icon: ArrowLeftRight, name: "Circle moves it", text: "USDC is destroyed on Stellar and made again on Base.", side: "out" },
            { icon: Wallet, name: "Your Base wallet", text: "Ready to spend. As safe as that wallet is.", side: "out" },
          ]} />
          <P>
            An agent watches the Base wallet and asks for a refill when it runs low. It can only ask. The contract on
            Stellar decides, and it says no to anything over your limits.
          </P>
        </>
      ) },
      { id: "words", title: "Four words to know", body: (
        <Facts head={["Word", "What it means"]} rows={[
          ["Treasury", "A contract on Stellar that holds your USDC. It has its own address, like a wallet."],
          ["Owner key", "The key that controls everything. Your browser makes it, and it never leaves that browser unless you move the backup file."],
          ["Agent", "The program that sends refills. It has its own key, which can't withdraw, change limits or pick another wallet."],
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
    about: "From an empty page to the first refill. You need a browser and nothing else.",
    parts: [
      { id: "setup", title: "Set up your treasury", body: (
        <ol className="steps">
          <li><strong>Create it.</strong> Open the <A href="/dashboard">dashboard</A> and press Create treasury. Your browser makes the owner key and downloads <C>treasury-owner-key.json</C>.</li>
          <li><strong>Put the backup file somewhere safe.</strong> A password manager or a USB stick works. Nobody can make a new one for you.</li>
          <li><strong>Approve your Base wallet.</strong> The dashboard shows its address. Compare it with your own, then press Approve this wallet.</li>
          <li><strong>Add USDC.</strong> Send it to the treasury address, or scan the code with your Stellar wallet. On testnet you get free test USDC from <A href="https://faucet.circle.com">Circle's faucet</A>.</li>
        </ol>
      ) },
      { id: "after", title: "What happens next", body: (
        <P>
          The agent looks at the Base wallet every few seconds. When it holds less than 50 USDC, the first refill
          leaves. You can follow it on the overview, and Money flow shows where every USDC came from and went.
        </P>
      ) },
      { id: "good", title: "Two things to do on the first day", body: (
        <ul className="points">
          <li>Open Rules and set the limits to amounts you could live with losing. <A href="#limits">How limits work</A> explains each one.</li>
          <li>Open Settings and set a password for your key. <A href="#safety">Keep your key safe</A> says what it protects.</li>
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
          The agent acts when the Base wallet drops below 50 USDC and fills it up to 100. Whoever runs the server can
          change those two numbers. Money already on its way counts as arrived, so it never sends the same refill twice.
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
        </>
      ) },
      { id: "try", title: "Try your own numbers", body: (
        <>
          <P>This is the agent's real rule, with the limits above and a bridge fee of 0.20 USDC.</P>
          <Suspense fallback={<Skeleton height={220} />}><Refill /></Suspense>
        </>
      ) },
      { id: "record", title: "Why you record spending", body: (
        <P>
          Stellar can't see what happens on Base. When you spend there, the contract still counts that money as outside.
          The dashboard notices and asks if it was you. Press Yes, record it, and there is room for new refills. If it
          wasn't you, press Freeze transfers instead.
        </P>
      ) },
      { id: "stopped", title: "When refills stop", body: (
        <Facts head={["Reason", "What to do"]} rows={[
          ["Transfers are frozen", "Press Unfreeze transfers when you are ready."],
          ["The Base wallet is not approved", "Approve it in Rules."],
          ["The treasury is almost empty", "Add USDC."],
          ["The daily limit is reached", "Wait until midnight UTC, or raise the limit in Rules."],
          ["Too much is outside", "Record what you spent, or raise the limit in Rules."],
          ["The bridge fee is too high", "Wait. The agent tries again by itself."],
        ]} />
      ) },
    ],
  },

  safety: {
    group: "Guide",
    title: "Keep your key safe",
    about: "Whoever holds the owner key controls the money. Tyche has no accounts and no way to reset it.",
    parts: [
      { id: "backup", title: "The backup file", body: (
        <>
          <P>
            <C>treasury-owner-key.json</C> is the key itself, without a password. Treat it like cash. You can download it
            again from Profile for as long as the key is in your browser.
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
          ["Money left your Base wallet and it wasn't you", "Press Freeze transfers. No more refills go there, and the treasury stays yours."],
          ["Someone may have your backup file", "Withdraw everything to a wallet of your own now. Freezing doesn't stop someone who holds the owner key."],
          ["You lost the browser or forgot the password", "Use the backup file on the Profile page."],
          ["You lost the backup file too", "If the key is still open in a browser, download a new one right away. If it isn't, nobody can get the money out."],
        ]} />
      ) },
      { id: "quantum", title: "Why the key is quantum-safe", body: (
        <P>
          Most wallets sign in a way that a large quantum computer could break one day. The treasury only accepts
          ML-DSA-65, a signature standard made to hold against them. That protection ends at Stellar: money on Base is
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
            The team keeps 5,000 USDC on Stellar and pays hosting and tools from Base. One person holds the owner key. The
            others can open the dashboard and watch, and nothing they press moves money.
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
            Savings stay behind the owner key. A little sits on Base for daily use. Once a week, one press on Yes,
            record it makes room for the next refill, and the overview shows the total in rupiah or another currency.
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
          key could send refills you didn't need, but only to your own wallet.
        </P>
      ) },
      { id: "back", title: "Can I bring money back from Base?", body: (
        <P>
          The app has no button for it yet. If you send USDC back to the treasury address yourself, record it under Move
          funds so it no longer counts as outside.
        </P>
      ) },
      { id: "fail", title: "Why did my withdrawal of the full balance fail?", body: (
        <P>A refill probably left first, so the balance was smaller than what you asked for. Freeze transfers, then withdraw.</P>
      ) },
      { id: "people", title: "Can several people control one treasury?", body: (
        <P>
          Not yet. A treasury has one owner key and one agent. Everyone else who can open the dashboard only watches.
          The Access page shows what each role may do.
        </P>
      ) },
      { id: "data", title: "What does Tyche know about me?", body: (
        <P>
          Your name, photo, links and settings stay in your browser. The treasury's address, payments and limits are on a
          public network, where everyone can read them.
        </P>
      ) },
      { id: "email", title: "Can I get an email when something happens?", body: (
        <P>Not yet. Settings has browser alerts, which work while the dashboard is open in a tab.</P>
      ) },
    ],
  },
};
