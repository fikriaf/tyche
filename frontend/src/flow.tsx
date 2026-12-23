// The Money flow page: where USDC came from and where it went, as the chain recorded it.
import "@xyflow/react/dist/base.css";
import { useMemo, useState, type ReactNode } from "react";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Button } from "@astryxdesign/core/Button";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { proportional, Table, type TableColumn } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Controls, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { ArrowDownLeft, ArrowUpRight, Landmark, ReceiptText, UsersRound, Wallet } from "lucide-react";
import { chainOf } from "../../backend/src/chains.ts";
import { perAddress, useMoney, type Movement, type Side } from "./money.ts";
import { When, Tx } from "./overview.tsx";
import { About, useTreasury, useWidth } from "./parts.tsx";
import { amount, exact, units, type Live } from "./treasury.ts";

type Place = "in" | "treasury" | "base" | "spent" | "out"; // base: a wallet on another chain
type Spot = Node<{ place: Place; title: string; value: string; note?: string; isWide: boolean; onPick?: () => void; isPicked?: boolean }, "spot">;

const short = (address: string) => `${address.slice(0, 5)}…${address.slice(-5)}`;
const nameOf = (address: string, { purse }: Live) => (address === purse?.address ? "Agent's purse" : short(address));
const times = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const ICONS = { in: ArrowDownLeft, treasury: Landmark, base: Wallet, spent: ReceiptText, out: ArrowUpRight };

function SpotNode({ data: { place, title, value, note, isWide, onPick, isPicked } }: NodeProps<Spot>) {
  const inside = (
    <>
      <span className="spot-title"><Icon icon={note?.endsWith("addresses") ? UsersRound : ICONS[place]} size="sm" />{title}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </>
  );
  return (
    <>
      {place !== "in" && <Handle type="target" position={isWide ? Position.Left : Position.Top} isConnectable={false} />}
      {onPick
        ? <button type="button" className={`spot ${place} nopan`} aria-pressed={isPicked} title="Show only these in the list" onClick={onPick}>{inside}</button>
        : <div className={`spot ${place}`}>{inside}</div>}
      {(place === "in" || place === "treasury" || place === "base") && <Handle type="source" position={isWide ? Position.Right : Position.Bottom} isConnectable={false} />}
    </>
  );
}
const NODES = { spot: SpotNode };

/** On a narrower screen the whole map shrinks. */
const SMALLEST = 300;

/** Which movements the list shows. */
type Filter = "all" | "in" | "out" | { out: boolean; other: string };
const keeps = (filter: Filter, m: Movement) =>
  filter === "all" || (typeof filter === "string" ? m.out === (filter === "out") : m.out === filter.out && m.other === filter.other);

function drawing(state: Live, list: Movement[], gone: bigint, width: number, filter: Filter, pick: (filter: Filter) => void) {
  const isWide = width >= 820;
  const incoming = perAddress(list.filter((m) => !m.out), 4);
  const outgoing = perAddress(list.filter((m) => m.out && m.refill === undefined), 3);
  const spent = units(state.status.usage.returned) + gone;

  const W = isWide ? 196 : Math.min(158, (width - 12) / 2), H = 92;
  const column = (width - W) / 3, row = H + (isWide ? 24 : 52);
  const spots: Spot[] = [], edges: Edge[] = [];
  const add = (id: string, place: Place, x: number, y: number, data: Pick<Spot["data"], "title" | "value" | "note" | "onPick" | "isPicked">) =>
    spots.push({ id, type: "spot", position: { x, y }, width: W, height: H, data: { ...data, place, isWide } });
  const join = (source: string, target: string, tone: string, animated = false) =>
    edges.push({ id: `${source}-${target}`, source, target, className: tone, animated, focusable: false });

  const sides = (place: "in" | "out", { top, rest }: ReturnType<typeof perAddress>) => {
    const side = (one: Side, i: number) => {
      const only = { out: place === "out", other: one.other! };
      const isPicked = typeof filter === "object" && filter.out === only.out && filter.other === only.other;
      return {
        id: `${place}${i}`,
        title: one.other ? nameOf(one.other, state) : "Created",
        value: amount(one.sum),
        note: times(one.count, place === "in" ? "deposit" : "withdrawal"),
        ...(one.other && { onPick: () => pick(isPicked ? "all" : only), isPicked }),
      };
    };
    return [
      ...top.map(side),
      ...(rest ? [{ id: `${place}rest`, title: "Others", value: amount(rest.sum), note: `${rest.addresses} more addresses` }] : []),
    ];
  };
  const left = sides("in", incoming), right = sides("out", outgoing);
  if (!left.length) left.push({ id: "in0", title: "Deposits", value: amount(0n), note: "Nothing yet" });

  const treasury = { title: "Your treasury", value: amount(units(state.balance)), note: "On Stellar" };
  const wallets = state.wallets.map((w) => {
    const coming = units(w.onTheWay), sent = list.filter((m) => m.refill === w.domain).reduce((sum, m) => sum + units(m.amount), 0n);
    return {
      id: `base${w.domain}`,
      title: `${w.name} wallet`,
      value: w.balance === null ? "Unknown" : amount(units(w.balance)),
      note: coming ? `${amount(coming)} on its way` : sent ? `${amount(sent)} refilled` : "No refills yet",
      isMoving: coming > 0n,
    };
  });
  const used = {
    title: wallets.length === 1 ? `Spent on ${state.wallets[0].name}` : "Spent", value: amount(spent),
    note: gone ? "Not all recorded yet" : "Recorded by you",
  };

  let height: number;
  if (isWide) {
    const count = wallets.length + right.length, rows = Math.max(left.length, count);
    const y = (i: number, count: number) => ((rows - count) / 2 + i) * row;
    left.forEach((side, i) => add(side.id, "in", 0, y(i, left.length), side));
    add("treasury", "treasury", column, y(0, 1), treasury);
    wallets.forEach((wallet, i) => add(wallet.id, "base", column * 2, y(i, count), wallet));
    add("spent", "spent", column * 3, y((wallets.length - 1) / 2, count), used);
    right.forEach((side, i) => add(side.id, "out", column * 2, y(wallets.length + i, count), side));
    height = rows * row - (row - H);
  } else {
    // Two columns, from top to bottom.
    const second = width - W, middle = second / 2;
    left.forEach((side, i) => add(side.id, "in", left.length === 1 ? middle : (i % 2) * second, Math.floor(i / 2) * (H + 12), side));
    const top = Math.ceil(left.length / 2) * (H + 12) + 40;
    add("treasury", "treasury", middle, top, treasury);
    const below = top + row + 8, x = right.length ? 0 : middle, isOne = wallets.length === 1;
    // Several wallets fill both columns, and the withdrawals follow. Below each other they would look like one path.
    const cell = (i: number) => [(i % 2) * second, below + Math.floor(i / 2) * (H + 12)] as const;
    wallets.forEach((wallet, i) => add(wallet.id, "base", ...(isOne ? [x, below] as const : cell(i)), wallet));
    right.forEach((side, i) => add(side.id, "out", ...(isOne ? [second, below + i * (H + 12)] as const : cell(wallets.length + i)), side));
    const last = isOne ? below + row : cell(wallets.length + right.length - 1)[1] + row;
    add("spent", "spent", isOne ? x : middle, last, used);
    height = Math.max(last + H, isOne ? below + right.length * (H + 12) : 0);
  }
  for (const side of left) join(side.id, "treasury", "to-treasury");
  for (const { id, isMoving } of wallets) {
    join("treasury", id, "to-base", isMoving);
    join(id, "spent", "to-spent");
  }
  for (const side of right) join("treasury", side.id, "to-out");
  return { spots, edges, height, isWide };
}

export default function Flow() {
  const { state, gone } = useTreasury();
  const money = useMoney(state.balance);
  const [box, width] = useWidth<HTMLDivElement>();
  const [filter, setFilter] = useState<Filter>("all");
  const list = money?.list ?? [];
  const { spots, edges, height, isWide } = useMemo(
    () => drawing(state, list, gone, Math.max(width, SMALLEST), filter, setFilter),
    [state, money, gone, width, filter],
  );
  const zoom = Math.min(1, width / SMALLEST);
  const shown = list.filter((m) => keeps(filter, m)).reverse();
  return (
    <VStack gap={6}>
      <section className="group">
        <VStack gap={1}>
          <Heading level={2}>Where your money goes, in USDC</Heading>
          <About>
            {money ? `Read from the Stellar network, since ${new Date(money.since).toLocaleDateString("en", { day: "numeric", month: "long" })}. ` : "Reading the Stellar network. "}
            {list.some((m) => m.other) && "Choose an address to see only its payments."}
          </About>
        </VStack>
        <div ref={box} className="flow" style={{ height: height * zoom + 8 }} role="group" aria-label="Map of your money: deposits, your treasury, your wallets, spending and withdrawals. The list below has every payment.">
          {width > 0 && (
            <ReactFlow
              // A new shape starts again from its own size and place.
              key={`${isWide}${width}${spots.length}`}
              nodes={spots}
              edges={edges}
              nodeTypes={NODES}
              defaultViewport={{ x: 0, y: 4, zoom }}
              minZoom={0.5}
              maxZoom={2}
              nodesDraggable={false}
              nodesConnectable={false}
              nodesFocusable={false}
              edgesFocusable={false}
              elementsSelectable={false}
              panOnDrag={isWide}
              zoomOnScroll={false}
              zoomOnPinch={false}
              zoomOnDoubleClick={false}
              panOnScroll={false}
              preventScrolling={false}
            >
              {isWide && <Controls showInteractive={false} fitViewOptions={{ padding: 0.02, maxZoom: 1 }} position="bottom-right" />}
            </ReactFlow>
          )}
        </div>
      </section>
      <VStack gap={3} as="section">
        <HStack justify="between" align="center" gap={3} wrap="wrap">
          <Heading level={2}>Money in and out</Heading>
          {typeof filter === "object"
            ? <Button label={`Only ${short(filter.other)}. Show all`} size="sm" onClick={() => setFilter("all")} />
            : (
              <SegmentedControl label="Payments shown" value={filter} onChange={(next) => setFilter(next as Filter)}>
                <SegmentedControlItem value="all" label="All" />
                <SegmentedControlItem value="in" label="In" />
                <SegmentedControlItem value="out" label="Out" />
              </SegmentedControl>
            )}
        </HStack>
        {money && !shown.length ? (
          <EmptyState
            title={list.length ? "Nothing here" : "No money has moved yet"}
            description={list.length ? "Choose All to see every payment." : "Your first deposit shows up here."}
            isCompact
          />
        ) : <Payments list={shown.slice(0, 100)} />}
        {shown.length > 100 && <About>The newest 100 of {shown.length} payments.</About>}
      </VStack>
    </VStack>
  );
}

const kind = (m: Movement) => (m.refill !== undefined ? `Refill to ${chainOf(m.refill).name}` : m.out ? "Withdrawal" : "Deposit");
const Kind = ({ of: m }: { of: Movement }) => (
  <HStack gap={2} align="center"><Icon icon={m.out ? ArrowUpRight : ArrowDownLeft} color="secondary" /><Text>{kind(m)}</Text></HStack>
);
const Sum = ({ of: m }: { of: Movement }) => <Text weight="semibold" hasTabularNumbers>{m.out ? "−" : "+"}{exact(units(m.amount))}</Text>;
function Who({ of: m }: { of: Movement }): ReactNode {
  const { state } = useTreasury();
  if (m.refill !== undefined) return <Text>Your {chainOf(m.refill).name} wallet</Text>;
  if (!m.other) return <Text color="secondary">{m.out ? "Destroyed" : "Created"}</Text>;
  return state.network === "testnet"
    ? <Link href={`https://stellar.expert/explorer/testnet/${m.other.startsWith("C") ? "contract" : "account"}/${m.other}`} isExternalLink hasUnderline>{nameOf(m.other, state)}</Link>
    : <Text>{nameOf(m.other, state)}</Text>;
}
const COLUMNS: TableColumn<Movement>[] = [
  { key: "kind", header: "What", renderCell: (m) => <Kind of={m} /> },
  { key: "amount", header: "Amount", renderCell: (m) => <Sum of={m} /> },
  { key: "other", header: "From or to", renderCell: (m) => <Who of={m} /> },
  { key: "at", header: "Time", width: proportional(0.9), renderCell: (m) => <When at={m.at} /> },
  { key: "hash", header: "Transaction", renderCell: (m) => <Tx hash={m.hash} /> },
];
const Payments = ({ list }: { list: Movement[] }) => (
  <>
    <div className="wide"><Table data={list} columns={COLUMNS} idKey="id" /></div>
    <div className="narrow">
      <List hasDividers edge="flush">
        {list.map((m) => (
          <ListItem
            key={m.id}
            label={<HStack justify="between" align="center" gap={3}><Sum of={m} /><When at={m.at} isSmall /></HStack>}
            description={
              <VStack gap={1}>
                <HStack justify="between" align="center" gap={3}><Kind of={m} /><Tx hash={m.hash} isSmall /></HStack>
                <Who of={m} />
              </VStack>
            }
          />
        ))}
      </List>
    </div>
  </>
);
