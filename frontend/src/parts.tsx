// Small pieces that more than one page uses.
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { TextInput, type TextInputProps } from "@astryxdesign/core/TextInput";
import { useToast } from "@astryxdesign/core/Toast";
import { VStack } from "@astryxdesign/core/VStack";
import { Copy } from "lucide-react";
import { usd } from "../../backend/src/agent.ts";
import { plain, type Live } from "./treasury.ts";

/** What every page of a running treasury can read. */
export const Treasury = createContext<{
  state: Live;
  mine: boolean;
  /** Money that left the Base wallet and is not recorded yet. */
  gone: bigint;
  refresh: () => Promise<void>;
}>(null!);
export const useTreasury = () => use(Treasury);

/**
 * An amount once it has stayed the same for a while, and zero until then. The
 * bridge can report a refill as arrived seconds before Base shows it, and in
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

/** Cents, unless that would hide part of the amount. */
export const exact = (value: bigint) => (value % 100_000n ? `${plain(value)} USDC` : usd(value));
export const amount = (value: bigint) => usd(value).replace(" USDC", "");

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
      await work();
      await refresh();
      if (done) toast({ body: done });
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

/** An address in groups of four, which are easier to compare. Copying still gives the plain address. */
export const Address = ({ value }: { value: string }) => (
  <Text as="p" display="block" className="address">
    {value.match(/.{1,4}/g)?.map((part, i) => <span key={i}>{part}</span>)}
  </Text>
);

/** Copies an address. In the menu it is only an icon. */
export function CopyButton({ value, isIcon }: { value: string; isIcon?: boolean }) {
  const toast = useToast();
  const copy = () => navigator.clipboard.writeText(value).then(
    () => toast({ body: "Address copied." }),
    () => toast({ type: "error", body: "The browser did not allow copying. Select the address in Move funds instead." }),
  );
  return isIcon
    ? <IconButton label="Copy address" tooltip="Copy address" icon={<Icon icon={Copy} />} variant="ghost" size="sm" onClick={copy} />
    : <Button label="Copy address" variant="primary" onClick={copy} />;
}

/** How to put USDC into the treasury. */
export function AddUsdc() {
  const { state } = useTreasury();
  return (
    <VStack gap={3}>
      <Text as="p">
        Send USDC on Stellar to your treasury address. This page updates by itself when it arrives.
      </Text>
      <Address value={state.treasury} />
      <HStack gap={2} wrap="wrap">
        <CopyButton value={state.treasury} />
        {state.network === "testnet" && (
          <Button label="Get free test USDC" href="https://faucet.circle.com" target="_blank" rel="noreferrer" />
        )}
      </HStack>
    </VStack>
  );
}

export const AmountInput = (props: Omit<TextInputProps, "type" | "inputMode" | "autoComplete">) => (
  <TextInput {...props} inputMode="decimal" autoComplete="off" width="100%" />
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
