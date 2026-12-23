// The pages where the owner changes something, and the first page of a new treasury.
import { useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { FileInput } from "@astryxdesign/core/FileInput";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { usd } from "../../backend/src/agent.ts";
import { About, AddUsdc, Address, AmountInput, exact, Setting, useAct, useTreasury } from "./parts.tsx";
import {
  createTreasury, downloadBackup, plain, recordSpent, restoreBackup, setApproved, setFrozen, setLimits, toUnits, units,
  withdrawal, type State,
} from "./treasury.ts";
import { Vault } from "./vault.tsx";

const invalid = (message?: string) => (message ? { type: "error" as const, message } : undefined);
/** Reads an amount above zero, or says what is wrong with it. */
function read(value: string): [units: bigint, wrong?: string] {
  try {
    const amount = toUnits(value);
    return amount ? [amount] : [0n, "Enter an amount above zero."];
  } catch (error) {
    return [0n, (error as Error).message];
  }
}
const Form = ({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) => (
  <form
    noValidate
    className="form"
    onSubmit={(event: FormEvent) => {
      event.preventDefault();
      onSubmit();
    }}
  >
    {children}
  </form>
);

// ---------- first run ----------

export function Setup({ state, refresh }: { state: State; refresh: () => Promise<void> }) {
  const { busy, act, trouble } = useAct(refresh);
  return (
    <div className="setup">
      <VStack gap={5} hAlign="start">
        <Heading level={1} type="display-3" id="title" tabIndex={-1}>Create your treasury</Heading>
        <Text as="p" display="block">
          A vault on Stellar that holds your USDC. Only your owner key can withdraw. An agent keeps your wallet on Base
          topped up, inside limits you set.
        </Text>
        <Banner
          status="warning"
          title="Keep the backup file safe"
          description="Your owner key is made in this browser, and a backup file downloads when you start. Whoever holds that file controls the money, and nobody can recover it for you."
        />
        <Button label="Create treasury" variant="primary" size="lg" isLoading={busy} onClick={() => act(createTreasury, "Treasury created.")} />
        <Text as="p" color="secondary" role="status">{busy && "Creating the treasury. This takes about half a minute."}</Text>
        {trouble}
      </VStack>
      <Vault state={state} />
    </div>
  );
}

// ---------- move funds ----------

const TABS = { add: ["Add", Add], withdraw: ["Withdraw", Withdraw], record: ["Record spending", Record_] } as const;

export function Funds({ tab }: { tab: string }) {
  const here = tab in TABS ? (tab as keyof typeof TABS) : "add";
  const Body = TABS[here][1];
  return (
    <VStack gap={5}>
      <TabList value={here} onChange={(value) => (location.hash = `funds/${value}`)} hasDivider aria-label="Move funds">
        {Object.entries(TABS).map(([value, [label]]) => <Tab key={value} value={value} label={label} />)}
      </TabList>
      <div className="narrow-form"><Body key={here} /></div>
    </VStack>
  );
}

function Add() {
  return (
    <VStack gap={3}>
      <Heading level={2}>Add USDC</Heading>
      <AddUsdc />
    </VStack>
  );
}

function Withdraw() {
  const { state, mine, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const freeze = useAct(refresh);
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [wrong, setWrong] = useState<{ amount?: string; to?: string }>({});
  const [order, setOrder] = useState<{ sum: string; to: string; send: () => Promise<void> }>();
  const holds = units(state.balance);

  function check() {
    let [sum, problem] = read(amount);
    if (sum > holds) problem = `The treasury holds only ${exact(holds)}.`;
    const place = to.trim();
    let send: (() => Promise<void>) | undefined;
    try {
      send = withdrawal(state, place, sum);
    } catch {}
    setWrong({ amount: problem, to: send ? undefined : "This is not a Stellar address. Check it for missing or wrong characters." });
    if (send && !problem) setOrder({ sum: exact(sum), to: place, send });
  }
  async function confirm() {
    const { sum, send } = order!;
    setOrder(undefined);
    if (await act(send, `Withdrew ${sum}.`)) {
      setAmount("");
      setTo("");
    }
  }
  const everything = holds > 0n && read(amount)[0] === holds;
  return (
    <Form onSubmit={check}>
      <Heading level={2}>Withdraw to a Stellar address</Heading>
      <About>Your agent's limits do not apply here.</About>
      <VStack gap={2} hAlign="start">
        <AmountInput
          label="Amount, in USDC"
          description={`The treasury holds ${exact(holds)}.`}
          value={amount}
          onChange={setAmount}
          isDisabled={!mine}
          status={invalid(wrong.amount)}
        />
        {mine && holds > 0n && <Button label="Use the full balance" size="sm" onClick={() => setAmount(plain(holds))} />}
      </VStack>
      {everything && state.approved && !state.status.frozen && (
        <Banner
          status="warning"
          title="Freeze transfers first"
          description="A refill can go out before your withdrawal and make it fail."
          endContent={
            <Button
              label="Freeze transfers"
              size="sm"
              isDisabled={!mine}
              isLoading={freeze.busy}
              onClick={() => freeze.act(() => setFrozen(state, true), "Transfers frozen.")}
            />
          }
        />
      )}
      {freeze.trouble}
      <TextInput
        label="To Stellar address"
        description="56 characters, starting with G or C."
        value={to}
        onChange={setTo}
        isDisabled={!mine}
        status={invalid(wrong.to)}
        autoComplete="off"
        autoCapitalize="characters"
        hasSpellCheck={false}
        width="100%"
      />
      <Button label="Withdraw" type="submit" variant="primary" isDisabled={!mine} isLoading={busy} />
      {trouble}
      <Dialog isOpen={Boolean(order)} onOpenChange={() => setOrder(undefined)} width={520}>
        {order && (
          <Layout
            height="auto"
            header={<DialogHeader title={`Withdraw ${order.sum}?`} hasDivider={false} />}
            content={
              <LayoutContent>
                <VStack gap={3}>
                  <Text as="p" display="block">It goes to this address:</Text>
                  <Address value={order.to} />
                  <Text as="p" display="block">
                    You can't undo a withdrawal. Check that every character of the address is right.
                  </Text>
                </VStack>
              </LayoutContent>
            }
            footer={
              <LayoutFooter hasDivider={false}>
                <HStack gap={2} justify="end" wrap="wrap">
                  <Button label="Cancel" onClick={() => setOrder(undefined)} />
                  <Button label="Withdraw" variant="primary" onClick={confirm} />
                </HStack>
              </LayoutFooter>
            }
          />
        )}
      </Dialog>
    </Form>
  );
}

function Record_() {
  const { state, mine, gone, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const [amount, setAmount] = useState("");
  const [wrong, setWrong] = useState<string>();
  const exposure = units(state.status.usage.exposure);

  async function save() {
    let [sum, problem] = read(amount);
    if (sum > exposure) problem = `Only ${exact(exposure)} is counted as outside.`;
    setWrong(problem);
    if (!problem && (await act(() => recordSpent(state, sum), `Recorded ${exact(sum)}.`))) setAmount("");
  }
  return (
    <Form onSubmit={save}>
      <Heading level={2}>Record money you spent on Base</Heading>
      <About>
        Your treasury can't see what happens on Base. It counts money as outside until you record that you spent it or
        sent it back. That makes room for more refills.
      </About>
      <VStack gap={2} hAlign="start">
        <AmountInput
          label="Spent or sent back, in USDC"
          description={exposure ? `${exact(exposure)} is counted as outside.` : "Nothing is counted as outside, so there is nothing to record."}
          value={amount}
          onChange={setAmount}
          isDisabled={!mine || !exposure}
          status={invalid(wrong)}
        />
        {mine && gone > 0n && (
          <HStack gap={3} align="center" wrap="wrap">
            <Text>It looks like {exact(gone)} has left your Base wallet.</Text>
            <Button label="Use this amount" size="sm" onClick={() => setAmount(plain(gone))} />
          </HStack>
        )}
      </VStack>
      <Button label="Record" type="submit" variant="primary" isDisabled={!mine || !exposure} isLoading={busy} />
      <Text type="supporting" color="secondary">Recorded so far: {exact(units(state.status.usage.returned))}.</Text>
      {trouble}
    </Form>
  );
}

// ---------- rules ----------

const FIELDS = [
  ["per_transfer", "Per transfer, in USDC", undefined],
  ["per_day", "Per day, in USDC", "Resets at midnight UTC, so up to twice this can move around midnight."],
  ["max_exposure", "Outside at once, in USDC", "Money sent to Base that you have not recorded as spent or sent back."],
] as const;
type Limit = (typeof FIELDS)[number][0];

export function Rules() {
  const { state, mine, refresh } = useTreasury();
  const wallet = useAct(refresh), limits = useAct(refresh);
  const { policy } = state.status;
  // Only what was typed. The rest shows what is saved.
  const [draft, setDraft] = useState<Partial<Record<Limit, string>>>({});
  const [wrong, setWrong] = useState<Partial<Record<Limit, string>>>({});
  const value = (name: Limit) => draft[name] ?? plain(policy[name]);
  const edited = FIELDS.some(([name]) => value(name) !== plain(policy[name]));
  const clear = () => {
    setDraft({});
    setWrong({});
  };
  async function save() {
    const problems: typeof wrong = {};
    const next = {} as Record<Limit, bigint>;
    for (const [name] of FIELDS)
      try {
        next[name] = toUnits(value(name));
      } catch (error) {
        problems[name] = (error as Error).message;
      }
    setWrong(problems);
    if (!Object.keys(problems).length && (await limits.act(() => setLimits(state, next), "Limits saved."))) clear();
  }
  return (
    <div>
      <Setting title="Limits" about={
        <About>
          The treasury refuses any agent transfer above these. They do not limit your own withdrawals. A bridge fee
          above {usd(units(policy.max_fee))} is refused too.
        </About>
      }>
        <Form onSubmit={save}>
          {FIELDS.map(([name, label, hint]) => (
            <AmountInput
              key={name}
              label={label}
              description={hint}
              value={value(name)}
              onChange={(typed) => setDraft({ ...draft, [name]: typed })}
              isDisabled={!mine}
              status={invalid(wrong[name])}
            />
          ))}
          <HStack gap={2} wrap="wrap">
            <Button label="Save limits" type="submit" variant="primary" isDisabled={!mine || !edited} isLoading={limits.busy} />
            {edited && <Button label="Discard changes" variant="ghost" onClick={clear} />}
          </HStack>
          {limits.trouble}
        </Form>
      </Setting>
      <Setting title="Base wallet" about={<About>The agent can only send to a wallet you approved.</About>}>
        <Address value={state.baseWallet} />
        <Badge variant={state.approved ? "success" : "warning"} label={state.approved ? "Approved" : "Not approved"} />
        <Button
          label={state.approved ? "Remove this wallet" : "Approve this wallet"}
          isDisabled={!mine}
          isLoading={wallet.busy}
          onClick={() => wallet.act(() => setApproved(state, !state.approved), state.approved ? "Base wallet removed." : "Base wallet approved.")}
        />
        {wallet.trouble}
      </Setting>
    </div>
  );
}

// ---------- owner key ----------

export function OwnerKey() {
  const { state, mine, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  return mine ? (
    <Setting title="Key backup" about={
      <About>
        Your owner key is stored in this browser only, so clearing this site's data deletes it. Whoever holds the backup
        file controls the money, and nobody can recover it for you.
      </About>
    }>
      <Badge variant="success" label="The key is in this browser" />
      <Button label="Download key backup" onClick={downloadBackup} />
    </Setting>
  ) : (
    <Setting title="Use a key backup" about={<About>Choose the backup file of this treasury to control it from this browser.</About>}>
      <FileInput
        label="Backup file"
        description="It is named treasury-owner-key.json."
        accept="application/json"
        value={null}
        isLoading={busy}
        width="100%"
        onChange={(file) => file instanceof File && void act(() => restoreBackup(file, state), "Key loaded. This browser can sign now.")}
      />
      {trouble}
    </Setting>
  );
}
