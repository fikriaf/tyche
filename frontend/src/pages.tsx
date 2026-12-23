// The pages where the owner changes something, and the first page of a new treasury.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { ArrowDownToLine, ArrowUpFromLine, ReceiptText } from "lucide-react";
import { chainOf } from "../../backend/src/chains.ts";
import { readCall, toUnits, usd } from "../../backend/src/treasury.ts";
import { About, AddUsdc, Address, AmountInput, Local, Setting, WalletAddress, useAct, useTreasury } from "./parts.tsx";
import {
  createTreasury, exact, hasApproved, holdsKey, needsPassword, plain, recordSpent, setApproved, setFrozen, setLimits, totalWith, units,
  walletWords, withdrawal, type State,
} from "./treasury.ts";
import { Unlock } from "./password.tsx";
import { Vault } from "./vault.tsx";

export const invalid = (message?: string) => (message ? { type: "error" as const, message } : undefined);
/** Reads an amount above zero, or says what is wrong with it. */
export function read(value: string): [units: bigint, wrong?: string] {
  try {
    const amount = toUnits(value);
    return amount ? [amount] : [0n, "Enter an amount above zero."];
  } catch (error) {
    return [0n, (error as Error).message];
  }
}
export const Form = ({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) => (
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
        {needsPassword() && <Unlock refresh={refresh} />}
        <Heading level={1} type="display-3" id="title" tabIndex={-1}>Create your treasury</Heading>
        <Text as="p" display="block">
          A vault on Stellar that holds your USDC. Only your owner key can withdraw. An agent keeps your wallets on
          other chains topped up, inside limits you set.
        </Text>
        <Text as="p" display="block">
          The safest place for that key is the signer app. Open it, connect it to <strong>{location.origin}</strong> and
          enter the name and password you signed in with. That creates your treasury.
        </Text>
        <Banner
          status="warning"
          title="For a demo, the key can live in this browser"
          description="Whoever controls this page could then take it. A backup file downloads when you start. Whoever holds that file controls the money, and nobody can recover it for you."
        />
        <Button label="Create with a key in this browser" variant="primary" size="lg" isLoading={busy} onClick={() => act(createTreasury, "Treasury created.")} />
        <Text as="p" color="secondary" role="status">{busy && "Creating the treasury. This takes about half a minute."}</Text>
        {trouble}
      </VStack>
      <Vault state={state} />
    </div>
  );
}

// ---------- move funds ----------

const TABS = {
  add: ["Add", ArrowDownToLine, Add],
  withdraw: ["Withdraw", ArrowUpFromLine, Withdraw],
  record: ["Record spending", ReceiptText, Spending],
} as const;

export function Funds({ tab }: { tab: string }) {
  const here = Object.hasOwn(TABS, tab) ? (tab as keyof typeof TABS) : "add";
  const Body = TABS[here][2];
  return (
    <VStack gap={6}>
      <TabList value={here} onChange={(value) => (location.hash = `funds/${value}`)} hasDivider aria-label="Move funds">
        {Object.entries(TABS).map(([value, [label, icon]]) => (
          <Tab key={value} value={value} label={label} icon={<Icon icon={icon} />} />
        ))}
      </TabList>
      <div className="funds"><Body key={here} /></div>
    </VStack>
  );
}

/** What the numbers are now and what they become. The last one is the result. */
const Sums = ({ title, rows, worth, children }: {
  title: string;
  rows: [label: string, value: string][];
  /** Shows the result in the person's own currency too. */
  worth?: bigint;
  children?: ReactNode;
}) => (
  <Card padding={5} className="sums">
    <VStack gap={4}>
      <Heading level={2}>{title}</Heading>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt><Text color="secondary">{label}</Text></dt>
            <dd>
              <Text hasTabularNumbers>{value}</Text>
              {worth !== undefined && value === rows.at(-1)![1] && label === rows.at(-1)![0] && <Local value={worth} />}
            </dd>
          </div>
        ))}
      </dl>
      {children}
    </VStack>
  </Card>
);
/** The amount someone is typing, once it is one. */
const typed = (value: string) => read(value)[0];

function Add() {
  const { state } = useTreasury();
  const holds = units(state.balance);
  // Refills lower the balance in between, so only the steps up are money that came in.
  const last = useRef(holds);
  const [arrived, setArrived] = useState(0n);
  useEffect(() => {
    const step = holds - last.current;
    last.current = holds;
    if (step > 0n) setArrived((sum) => sum + step);
  }, [holds]);
  return (
    <>
      <Card padding={6}>
        <VStack gap={3}>
          <Heading level={2}>Add USDC</Heading>
          <AddUsdc />
        </VStack>
      </Card>
      <Sums title="Your treasury" worth={holds} rows={[["Arrived just now", exact(arrived)], ["Balance", exact(holds)]]}>
        <HStack gap={2} align="center" role="status">
          <span aria-hidden="true"><StatusDot variant={arrived ? "success" : "warning"} label="" isPulsing={!arrived} /></span>
          <Text>{arrived ? `${exact(arrived)} arrived.` : "Waiting for your USDC. This updates by itself."}</Text>
        </HStack>
        {hasApproved(state)
          ? <About>Your agent uses it to keep your {walletWords(state)} topped up.</About>
          : <About>The agent can't use it until you approve {state.wallets.length === 1 ? `your ${walletWords(state)}` : "a wallet"} in <Link href="#overview" hasUnderline>Overview</Link>.</About>}
      </Sums>
    </>
  );
}

function Withdraw() {
  const { state, canAct, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [wrong, setWrong] = useState<{ amount?: string; to?: string }>({});
  const [order, setOrder] = useState<{ sum: bigint; all: boolean; to: string; send: () => Promise<unknown> }>();
  const holds = units(state.balance), out = typed(amount);

  function check() {
    let [sum, problem] = read(amount);
    if (sum > holds) problem = `The treasury holds only ${exact(holds)}.`;
    const place = to.trim();
    let send: (() => Promise<unknown>) | undefined, misplaced: string | undefined;
    try {
      send = withdrawal(state, place, sum);
    } catch (error) {
      misplaced = (error as Error).message;
    }
    setWrong({ amount: problem, to: misplaced });
    if (send && !problem) setOrder({ sum, all: sum === holds, to: place, send });
  }
  async function confirm() {
    const { sum, all, send } = order!;
    setOrder(undefined);
    if (await act(send, all ? "Withdrew everything." : `Withdrew ${exact(sum)}.`)) {
      setAmount("");
      setTo("");
    }
  }
  const change = (value: string) => {
    setAmount(value);
    setWrong({ to: wrong.to });
  };
  /** A share of the balance in whole cents. */
  const share = (percent: bigint) => plain(((holds * percent) / 100n / 100_000n) * 100_000n);
  return (
    <>
      <Card padding={6}>
        <Form onSubmit={check}>
          <VStack gap={2}>
            <Heading level={2}>Withdraw to a Stellar address</Heading>
            <About>Your agent's limits do not apply here.</About>
          </VStack>
          <VStack gap={2} hAlign="start">
            <AmountInput
              label="Amount, in USDC"
              size="lg"
              value={amount}
              onChange={change}
              isDisabled={!canAct}
              status={invalid(wrong.amount)}
            />
            {canAct && holds > 0n && (
              <HStack gap={2} wrap="wrap">
                <Button label="25%" size="sm" onClick={() => change(share(25n))} />
                <Button label="50%" size="sm" onClick={() => change(share(50n))} />
                <Button label="Full balance" size="sm" onClick={() => change(plain(holds))} />
              </HStack>
            )}
          </VStack>
          <TextInput
            label="To Stellar address"
            description="56 characters, starting with G or C."
            size="lg"
            value={to}
            onChange={(value) => {
              setTo(value);
              setWrong({ amount: wrong.amount });
            }}
            isDisabled={!canAct}
            status={invalid(wrong.to)}
            autoComplete="off"
            autoCapitalize="characters"
            hasSpellCheck={false}
            width="100%"
          />
          <Button label="Withdraw" type="submit" variant="primary" size="lg" isDisabled={!canAct} isLoading={busy} />
          {trouble}
        </Form>
      </Card>
      <Sums title="After this" worth={out > holds ? undefined : holds - out} rows={[
        ["In the treasury now", exact(holds)],
        ["You withdraw", out ? `−${exact(out)}` : exact(0n)],
        ["Left in the treasury", out > holds ? "Not enough" : exact(holds - out)],
      ]}>
        <About>Withdrawals go out right away and can't be undone.</About>
      </Sums>
      <Dialog isOpen={Boolean(order)} onOpenChange={() => setOrder(undefined)} width={520}>
        {order && (
          <Layout
            height="auto"
            header={<DialogHeader title={order.all ? `Withdraw everything, now ${exact(order.sum)}?` : `Withdraw ${exact(order.sum)}?`} hasDivider={false} />}
            content={
              <LayoutContent>
                <VStack gap={3}>
                  <Text as="p" display="block">It goes to this address:</Text>
                  <Address value={order.to} />
                  <Text as="p" display="block">
                    You can't undo a withdrawal. Check that every character of the address is right.
                    {order.all ? " If the balance changes before it goes out, the whole new balance goes."
                      : holds >= order.sum && ` It leaves ${exact(holds - order.sum)} in the treasury.`}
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
    </>
  );
}

function Spending() {
  const { state, canAct, gone, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  // What the owner came to review from the overview.
  const [amount, setAmount] = useState(canAct && gone ? plain(gone) : "");
  const [wrong, setWrong] = useState<string>();
  const { policy, usage } = state.status;
  const exposure = units(usage.exposure), returned = units(usage.returned), limit = units(policy.max_exposure), back = typed(amount);
  const room = (outside: bigint) => usd(limit > outside ? limit - outside : 0n);
  const prevReturned = useRef(usage.returned);
  useEffect(() => {
    if (usage.returned !== prevReturned.current) {
      prevReturned.current = usage.returned;
      setAmount("");
    }
  }, [usage.returned]);
  const pendingSign = Boolean(
    !holdsKey(state) && state.request && !state.request.answer && (() => {
      try { return readCall(state.request.call).fn === "record_return"; } catch { return false; }
    })(),
  );

  async function save() {
    let [sum, problem] = read(amount);
    if (sum > exposure) problem = `Only ${exact(exposure)} is counted as outside.`;
    setWrong(problem);
    if (!problem && (await act(() => recordSpent(state, sum), `Recorded ${exact(sum)}.`)) && holdsKey(state)) setAmount("");
  }
  return (
    <>
      <Card padding={6}>
        <Form onSubmit={save}>
          <VStack gap={2}>
            <Heading level={2}>Record money you spent{state.wallets.length === 1 && ` on ${state.wallets[0].name}`}</Heading>
            <About>
              Your treasury cannot see what happens on {state.wallets.length === 1 ? state.wallets[0].name : "other chains"}. Review your records, including bridge fees. Recording changes the accounting and does not move money.
            </About>
          </VStack>
          {pendingSign && (
            <Banner
              status="warning"
              title="Pending signer approval"
              description="Nothing has changed on-chain yet. Approve in your signer app to update capacity, or reject to leave capacity unchanged."
            />
          )}
          <VStack gap={2} hAlign="start">
            <AmountInput
              label="Spent or sent back, in USDC"
              description={exposure ? undefined : "Nothing is counted as outside, so there is nothing to record."}
              size="lg"
              value={amount}
              onChange={(value) => {
                setAmount(value);
                setWrong(undefined);
              }}
              isDisabled={!canAct || !exposure}
              status={invalid(wrong)}
            />
            {canAct && gone > 0n && (
              <HStack gap={3} align="center" wrap="wrap">
                <Text>
                  Estimated difference, including fees: {exact(gone)}. This does not verify spending.
                </Text>
                {amount !== plain(gone) && (
                  <Button label="Use this amount" size="sm" onClick={() => {
                    setAmount(plain(gone));
                    setWrong(undefined);
                  }} />
                )}
              </HStack>
            )}
          </VStack>
          <Button label="Record" type="submit" variant="primary" size="lg" isDisabled={!canAct || !exposure} isLoading={busy} />
          {trouble}
        </Form>
      </Card>
      <Sums title="After this" rows={[
        ["Counted as outside now", exact(exposure)],
        ["Total to sign", exact(back > exposure ? returned : totalWith(state, back))],
        ["You record", back ? `−${exact(back)}` : exact(0n)],
        ["Still outside", back > exposure ? "More than is outside" : exact(exposure - back)],
        ["Room for refills now", room(exposure)],
        ["Room after this", back > exposure ? "More than is outside" : room(exposure - back)],
      ]}>
        <About>
          Recording moves no money. It only changes what your treasury counts. You sign the total of all you recorded:{" "}
          {exact(returned)} so far, {exact(back > exposure ? returned : totalWith(state, back))} after this.
        </About>
      </Sums>
    </>
  );
}

// ---------- rules ----------

const FIELDS = [
  ["per_transfer", "Per transfer, in USDC", undefined],
  ["per_day", "Per day, in USDC", "Resets at midnight UTC, so up to twice this can move around midnight."],
  ["max_exposure", "Outside at once, in USDC", "Money sent to your wallets that you have not recorded as spent or sent back."],
] as const;
type Limit = (typeof FIELDS)[number][0];

export function Rules() {
  const { state, canAct, refresh } = useTreasury();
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
              onChange={(typed) => {
                setDraft({ ...draft, [name]: typed });
                setWrong({ ...wrong, [name]: undefined });
              }}
              isDisabled={!canAct}
              status={invalid(wrong[name])}
            />
          ))}
          <HStack gap={2} wrap="wrap">
            <Button label="Save limits" type="submit" variant="primary" isDisabled={!canAct || !edited} isLoading={limits.busy} />
            {edited && <Button label="Discard changes" variant="ghost" onClick={clear} />}
          </HStack>
          {limits.trouble}
        </Form>
      </Setting>
      <Setting title={state.wallets.length === 1 ? `${state.wallets[0].name} wallet` : "Wallets"} about={
        <>
          <About>The agent can only send to a wallet you approved.</About>
          {state.wallets.length > 1 && <About>The limits count all of them together. When they don't cover every wallet, the emptiest one goes first.</About>}
        </>
      }>
        {state.wallets.map((w) => (
          <VStack key={w.domain} gap={2} hAlign="start">
            {state.wallets.length > 1 && <Heading level={3}>{w.name}</Heading>}
            <WalletAddress wallet={w} />
            <About>Below {usd(units(w.floor))}, the agent fills it up to {usd(units(w.target))}.</About>
            <Badge variant={w.approved ? "success" : "warning"} label={w.approved ? "Approved" : "Not approved"} />
            <Button
              label={w.approved ? "Remove this wallet" : "Approve this wallet"}
              isDisabled={!canAct}
              isLoading={wallet.busy}
              onClick={() => wallet.act(() => setApproved(state, !w.approved, w), `${w.name} wallet ${w.approved ? "removed" : "approved"}.`)}
            />
          </VStack>
        ))}
        {state.oldWallets!.length > 0 && (
          <About>The agent no longer uses these wallets, but the treasury still lets it pay them:</About>
        )}
        {state.oldWallets!.map((old) => (
          <VStack key={`${old.domain} ${old.account}`} gap={2} hAlign="start">
            <Text weight="medium">On {chainOf(old.domain).name}</Text>
            <Address value={old.account} />
            <Button label="Remove this old wallet" size="sm" isDisabled={!canAct} isLoading={wallet.busy} onClick={() => wallet.act(() => setApproved(state, false, old), "Old wallet removed.")} />
          </VStack>
        ))}
        {wallet.trouble}
      </Setting>
    </div>
  );
}
