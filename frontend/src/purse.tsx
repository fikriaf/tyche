// The agent's purse: what it may spend on the web, on whom, and what it bought.
import { useState } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { toUnits } from "../../backend/src/treasury.ts";
import { Form, invalid, read } from "./pages.tsx";
import { About, Address, AmountInput, Group, Row, Setting, useAct, useTreasury } from "./parts.tsx";
import { buy, createPurse, exact, plain, setPayee, setPurseLimits, takeBack, units, withdrawal, type Live, type Purse } from "./treasury.ts";

export function PursePage() {
  const { state, account, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const { purse } = state;
  if (purse) return <Open state={state} purse={purse} />;
  if (purse === null) return <About>Stellar can't show the purse right now. It is still there, and this page tries again by itself.</About>;
  return (
    <Setting title="Let the agent pay for things on the web" about={
      <About>
        Some web services ask for a small payment with each request, with a standard called x402. The purse is a second
        contract with its own USDC. The agent can pay from it, but only to payees you approve and up to limits you set.
        These payments never come out of the treasury.
      </About>
    }>
      <Button label="Create the purse" variant="primary" isDisabled={account.role === "viewer"} isLoading={busy} onClick={() => act(createPurse, "Purse created.")} />
      <About>It starts empty and without payees, so the agent can't pay anyone yet.</About>
      {trouble}
    </Setting>
  );
}

const LIMITS = [
  ["per_payment", "Per payment, in USDC", undefined],
  ["per_day", "Per day, in USDC", "Resets at midnight UTC, so up to twice this can move around midnight."],
] as const;
type Limit = (typeof LIMITS)[number][0];
/** /bridge-fee becomes Bridge fee. */
const wordsOf = (address: string) => new URL(address).pathname.slice(1).replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());

function Open({ state, purse }: { state: Live; purse: Purse }) {
  const { account, canAct, refresh } = useTreasury();
  const money = useAct(refresh), limits = useAct(refresh), payees = useAct(refresh), shop = useAct(refresh);
  const [amount, setAmount] = useState("");
  const [payee, setPayeeText] = useState("");
  const [url, setUrl] = useState("");
  const [bought, setBought] = useState<Awaited<ReturnType<typeof buy>>>();
  const [draft, setDraft] = useState<Partial<Record<Limit, string>>>({});
  const [wrong, setWrong] = useState<Partial<Record<Limit | "amount", string>>>({});
  const holds = units(purse.balance), { demo } = purse;
  const value = (name: Limit) => draft[name] ?? plain(purse.limits[name]);
  const edited = LIMITS.some(([name]) => value(name) !== plain(purse.limits[name]));

  async function fund() {
    let [sum, problem] = read(amount);
    if (sum > units(state.balance)) problem = `The treasury holds only ${exact(units(state.balance))}.`;
    setWrong({ ...wrong, amount: problem });
    if (!problem && (await money.act(() => withdrawal(state, purse.address, sum)(), `Moved ${exact(sum)} to the purse.`))) setAmount("");
  }
  async function save() {
    const problems: typeof wrong = {};
    const next = {} as Record<Limit, bigint>;
    for (const [name] of LIMITS)
      try {
        next[name] = toUnits(value(name));
      } catch (error) {
        problems[name] = (error as Error).message;
      }
    setWrong(problems);
    if (!Object.keys(problems).length && (await limits.act(() => setPurseLimits(state, next), "Limits saved."))) setDraft({});
  }
  async function approve(address: string) {
    if (await payees.act(async () => setPayee(state, address.trim(), true), "Payee approved.")) setPayeeText("");
  }
  async function pay(address: string) {
    setBought(undefined);
    await shop.act(async () => setBought(await buy(address)));
  }
  return (
    <div>
      <Setting title="Money" about={<About>The agent can't pay more than what is in here. You can take it back at any time, also while transfers are frozen.</About>}>
        <Text type="large" weight="semibold" hasTabularNumbers>{exact(holds)}</Text>
        <Address value={purse.address} />
        <Form onSubmit={fund}>
          <AmountInput
            label="Move from the treasury, in USDC"
            value={amount}
            onChange={(typed) => {
              setAmount(typed);
              setWrong({ ...wrong, amount: undefined });
            }}
            isDisabled={!canAct}
            status={invalid(wrong.amount)}
          />
          <HStack gap={2} wrap="wrap">
            <Button label="Fund the purse" type="submit" variant="primary" isDisabled={!canAct} isLoading={money.busy} />
            <Button label="Take everything back" isDisabled={!canAct || !holds} isLoading={money.busy} onClick={() => money.act(() => takeBack(state), "The money is back in the treasury.")} />
          </HStack>
        </Form>
        {money.trouble}
      </Setting>
      <Setting title="Limits" about={<About>The purse refuses any payment above these. The agent paid {exact(units(purse.paidToday))} today.</About>}>
        <Form onSubmit={save}>
          {LIMITS.map(([name, label, hint]) => (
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
          <Button label="Save limits" type="submit" variant="primary" isDisabled={!canAct || !edited} isLoading={limits.busy} />
          {limits.trouble}
        </Form>
      </Setting>
      <Setting title="Payees" about={<About>The agent can only pay an address you approved. Get it from the service itself, not from an error message.</About>}>
        {purse.payees.map((address) => (
          <VStack key={address} gap={2} hAlign="start">
            <Address value={address} />
            <Button label="Remove this payee" size="sm" isDisabled={!canAct} isLoading={payees.busy} onClick={() => payees.act(async () => setPayee(state, address, false), "Payee removed.")} />
          </VStack>
        ))}
        {!purse.payees.length && <About>No payees yet.</About>}
        <Form onSubmit={() => approve(payee)}>
          <TextInput
            label="Stellar address of a payee"
            value={payee}
            onChange={setPayeeText}
            isDisabled={!canAct}
            autoComplete="off"
            autoCapitalize="characters"
            hasSpellCheck={false}
            width="100%"
          />
          <HStack gap={2} wrap="wrap">
            <Button label="Approve payee" type="submit" variant="primary" isDisabled={!canAct || !payee} isLoading={payees.busy} />
            {demo && !purse.payees.includes(demo.payTo) && (
              <Button label="Approve the test shop" isDisabled={!canAct} isLoading={payees.busy} onClick={() => approve(demo.payTo)} />
            )}
          </HStack>
        </Form>
        {payees.trouble}
      </Setting>
      <Setting title="Buy something" about={
        <About>The agent opens a web address. If it costs money, the agent checks the price and pays from the purse. This needs no key of yours.</About>
      }>
        <Form onSubmit={() => pay(url.trim())}>
          <TextInput label="Web address" value={url} onChange={setUrl} autoComplete="off" hasSpellCheck={false} width="100%" />
          <Button label="Get it" type="submit" variant="primary" isDisabled={!url || account.role === "viewer"} isLoading={shop.busy} />
        </Form>
        {demo && (
          <VStack gap={2} hAlign="start">
            <About>The test shop on this local network sells data for test money:</About>
            <HStack gap={2} wrap="wrap">
              {demo.urls.map((address) => (
                <Button key={address} label={wordsOf(address)} size="sm" isDisabled={shop.busy || account.role === "viewer"} onClick={() => {
                  setUrl(address);
                  pay(address);
                }} />
              ))}
            </HStack>
          </VStack>
        )}
        {shop.trouble}
        {bought && (
          <VStack gap={2} role="status">
            <Text>{bought.paid ? `Paid ${exact(units(bought.paid.amount))}. The service answered:` : "This was free. The service answered:"}</Text>
            <pre className="answer" tabIndex={0}>{bought.body.slice(0, 2_000)}</pre>
          </VStack>
        )}
      </Setting>
      <Group title="Payments" about={!purse.payments.length && <About>None yet.</About>}>
        {purse.payments.map((p) => (
          <Row
            key={`${p.at}${p.url}`}
            label={exact(units(p.amount))}
            note={`${p.url}, ${new Date(p.at).toLocaleString()}`}
            end={<Badge
              variant={p.status === "paid" && p.delivered ? "success" : p.status === "unpaid" ? "neutral" : "warning"}
              label={p.status === "paid" ? (p.delivered ? "Paid" : "Paid, nothing came back")
                : p.status === "sending" ? "Not confirmed yet" : p.status === "unpaid" ? "Not taken" : "Unknown"}
            />}
          >
            <Text type="supporting" color="secondary">To {p.payTo.slice(0, 5)}…{p.payTo.slice(-5)}</Text>
          </Row>
        ))}
      </Group>
    </div>
  );
}
