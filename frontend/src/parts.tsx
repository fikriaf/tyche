// Small pieces that more than one page uses.
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { Avatar, type AvatarSize } from "@astryxdesign/core/Avatar";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Link } from "@astryxdesign/core/Link";
import { Text } from "@astryxdesign/core/Text";
import { TextInput, type TextInputProps } from "@astryxdesign/core/TextInput";
import { useToast } from "@astryxdesign/core/Toast";
import { VStack } from "@astryxdesign/core/VStack";
import { Copy } from "lucide-react";
import { encode } from "uqr";
import { chainOf } from "../../backend/src/chains.ts";
import { useCurrency } from "./money.ts";
import { draw } from "./photo.ts";
import { useSettings } from "./settings.ts";
import { ASKED, holdsKey, isAddress, renewAgent, type Account, type Live, type Wallet } from "./treasury.ts";

/** What every page of a running treasury can read. */
export const Treasury = createContext<{
  state: Live;
  mine: boolean;
  account: Account;
  /** The owner's buttons work: the key signs here, or the signer app is asked to. */
  canAct: boolean;
  /** The owner key is here, but it needs its password first. */
  locked: boolean;
  /** Money that left the wallets and is not recorded yet. */
  gone: bigint;
  refresh: () => Promise<void>;
}>(null!);
export const useTreasury = () => use(Treasury);
/** What someone is here. Whoever signs in without the owner's key can ask for changes, or only look. */
export function useRole() {
  const { mine, locked, account } = useTreasury();
  return mine ? "Owner" : locked ? "Owner, locked" : account.role === "viewer" ? "Viewer" : "Admin";
}

/** The profile photo, or the first letters of the name. */
export function Face({ size }: { size: AvatarSize }) {
  const role = useRole();
  const { name, photo } = useSettings();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [broken, setBroken] = useState("");
  useEffect(() => {
    if (canvas.current) draw(photo, canvas.current).catch(() => setBroken(photo));
  }, [photo]);
  return photo && broken !== photo
    ? <canvas ref={canvas} className="face" style={{ width: size, height: size }} aria-hidden="true" />
    : <Avatar name={name || role.split(",")[0]} alt="" size={size} tooltip={false} />;
}

/** The same amount in the person's own currency. */
export function Local({ value }: { value: bigint }) {
  const text = useCurrency().show(value);
  return text && <Text color="secondary" hasTabularNumbers>About {text}</Text>;
}

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const watcher = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    watcher.observe(ref.current!);
    return () => watcher.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * An amount once it has stayed the same for a while, and zero until then. The
 * bridge can report a refill as arrived seconds before the other chain shows it, and in
 * between that money looks spent. A record can't be undone, so wait it out.
 */
export function useSettled(value: bigint, ms = 6_000) {
  const [settled, setSettled] = useState(0n);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled === value ? value : 0n;
}

/**
 * Runs one action at a time. Good news is a toast. Bad news stays beside the
 * button, or becomes a toast if the person has already left that page.
 */
export function useAct(refresh: () => Promise<void>) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  async function act(work: () => Promise<unknown>, done?: string) {
    if (busy) return false;
    setBusy(true);
    setProblem("");
    try {
      const result = await work();
      await refresh();
      if (result === ASKED) toast({ body: "Now approve it in your signer app." });
      else if (done) toast({ body: done });
      return true;
    } catch (error) {
      const { message } = error as Error;
      if (here.current) setProblem(message);
      else toast({ type: "error", body: message });
      return false;
    } finally {
      setBusy(false);
      // The button may be gone now. Keep the keyboard on the page.
      setTimeout(() => document.activeElement === document.body && document.getElementById("title")?.focus());
    }
  }
  return { busy, act, trouble: problem ? <Banner status="error" title={problem} /> : null };
}

/** Shuts out whoever has the agent's old key. */
export function RenewAgent() {
  const { state, canAct, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  return (
    <VStack gap={2} hAlign="start">
      <Button label="Change the agent's key" size="sm" isDisabled={!canAct} isLoading={busy} onClick={() => act(() => renewAgent(state), "The agent has a new key.")} />
      {trouble}
    </VStack>
  );
}

/** An address in groups of four, which are easier to compare. Copying still gives the plain address. */
export const Address = ({ value }: { value: string }) => (
  <Text as="p" display="block" className="address">
    {value.match(/.{1,4}/g)?.map((part, i) => <span key={i}>{part}</span>)}
  </Text>
);

/** A wallet's address, and on Solana also where its money goes, because the signer app shows that one. */
export function WalletAddress({ wallet: { domain, name, address, account, trouble } }: { wallet: Wallet }) {
  const { network } = useTreasury().state;
  return (
    <>
      <Address value={address} />
      {account !== address && (
        <>
          <About>USDC goes to this wallet's token account. Your signer app shows this address:</About>
          <Address value={account} />
        </>
      )}
      {network === "testnet" && <Link href={chainOf(domain).explorer(account)} isExternalLink hasUnderline>View on {name}</Link>}
      {trouble && <About>{trouble}.</About>}
    </>
  );
}

export const networkName = ({ network }: Live) => (network === "local" ? "Local network, test money" : "Stellar testnet");
export const explorer = ({ treasury }: Live) => `https://stellar.expert/explorer/testnet/contract/${treasury}`;

/** Copies an address. In the menu it is only an icon. */
/** The logo at the top of the menu. */
export const Home = () => (
  <a className="home" href="/"><img src="/logo.svg" alt="Tyche" width="127" height="32" /></a>
);

export function CopyButton({ value, isIcon, what = "address" }: { value: string; isIcon?: boolean; what?: string }) {
  const toast = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(value); // missing on a plain http address
      toast({ body: `${what[0].toUpperCase()}${what.slice(1)} copied.` });
    } catch {
      toast({ type: "error", body: `The browser did not allow copying. ${what === "link" ? "Select the link and copy it" : "Show the address in Settings and select it there"}.` });
    }
  }
  return isIcon
    ? <IconButton label={`Copy ${what}`} tooltip={`Copy ${what}`} icon={<Icon icon={Copy} />} variant="ghost" size="sm" onClick={copy} />
    : <Button label={`Copy ${what}`} variant="primary" onClick={copy} />;
}

function QrCode({ value, label }: { value: string; label: string }) {
  // Scanners need the empty edge of four squares.
  const { data, size } = encode(value, { ecc: "M", border: 4 });
  const squares = data.flatMap((row, y) => row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={squares} />
    </svg>
  );
}

/** How to put USDC into the treasury. */
export function AddUsdc() {
  const { state } = useTreasury();
  // Money sent to a broken address is gone, so show none instead. Every address carries its own check.
  if (!isAddress(state.treasury))
    return <Banner status="error" title="The server sent a broken treasury address" description="Don't send anything. Reload the page, and check the server if this stays." />;
  return (
    <VStack gap={5}>
      <Text as="p" display="block">
        Send USDC on the Stellar network to this address, or scan the code with your Stellar wallet.
      </Text>
      <div className="deposit">
        <QrCode value={state.treasury} label="QR code of your treasury address" />
        <VStack gap={3} hAlign="start">
          <Text type="supporting" color="secondary">Treasury address</Text>
          <Address value={state.treasury} />
          <HStack gap={2} wrap="wrap">
            <CopyButton value={state.treasury} />
            {state.network === "testnet" && (
              <Button label="Get free test USDC" href="https://faucet.circle.com" target="_blank" rel="noreferrer" />
            )}
          </HStack>
        </VStack>
      </div>
      <Text type="supporting" color="secondary" display="block">
        Send only USDC. This app can't show or return anything else.{" "}
        {!holdsKey(state) && "Compare the address with the one in your signer app before you send: a hostile browser extension can change this page."}
      </Text>
    </VStack>
  );
}

export const AmountInput = (props: Omit<TextInputProps, "type" | "inputMode" | "autoComplete">) => (
  <TextInput {...props} inputMode="decimal" autoComplete="off" width="100%" />
);

/** A box of related rows. */
export const Group = ({ title, about, children }: { title: string; about?: ReactNode; children: ReactNode }) => (
  <section className="group">
    <VStack gap={1}>
      <Heading level={2}>{title}</Heading>
      {about}
    </VStack>
    <div className="rows">{children}</div>
  </section>
);
export const Row = ({ label, note, end, children }: { label: string; note?: ReactNode; end?: ReactNode; children?: ReactNode }) => (
  <div className="row">
    <VStack gap={0.5}>
      <Text weight="medium">{label}</Text>
      {note && <Text type="supporting" color="secondary">{note}</Text>}
    </VStack>
    {children && <div>{children}</div>}
    {end && <div className="end">{end}</div>}
  </div>
);

/** One thing the owner can change: what it means on the left, the controls on the right. */
export const Setting = ({ title, about, children }: { title: string; about: ReactNode; children: ReactNode }) => (
  <section className="setting">
    <VStack gap={2}>
      <Heading level={2}>{title}</Heading>
      {about}
    </VStack>
    <VStack gap={3} hAlign="start">{children}</VStack>
  </section>
);
export const About = ({ children }: { children: ReactNode }) => <Text as="p" display="block" color="secondary">{children}</Text>;
