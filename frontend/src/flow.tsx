// The Money flow page: where USDC came from and where it went, as the chain recorded it.
import "@xyflow/react/dist/base.css";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import {
  ControlButton, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps, type ReactFlowInstance, type XYPosition,
} from "@xyflow/react";
import { ArrowDownLeft, ArrowUpRight, Globe, Landmark, Expand, ReceiptText, UsersRound, Wallet, WalletCards } from "lucide-react";
import { chainOf } from "../../backend/src/chains.ts";
import { perAddress, trace, useMoney, type Movement } from "./money.ts";
import { When, Tx } from "./overview.tsx";
import { About, Address, CopyButton, useTreasury, useWidth } from "./parts.tsx";
import { amount, exact, units, type Live } from "./treasury.ts";

/** base: a wallet on another chain. payee: who the purse paid. */
type Place = "in" | "treasury" | "base" | "spent" | "purse" | "out" | "payee";
type Spot = Node<{
  place: Place; title: string; value: string; note?: string; address?: string; link?: string; isWide: boolean;
  /** Which payments touched it. A group of smaller addresses has none, and opens instead. */
  holds?: (m: Movement) => boolean;
  onPick?: () => void; isPicked?: boolean;
}, "spot">;

const short = (address: string) => `${address.slice(0, 5)}…${address.slice(-5)}`;
const nameOf = (address: string, { purse }: Live) => (address === purse?.address ? "Agent's purse" : short(address));
const times = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const total = (list: Movement[]) => list.reduce((sum, m) => sum + units(m.amount), 0n);
const stellar = ({ network }: Live, address: string | null) =>
  network === "testnet" && address ? `https://stellar.expert/explorer/testnet/${address.startsWith("C") ? "contract" : "account"}/${address}` : undefined;
const ICONS = { in: ArrowDownLeft, treasury: Landmark, base: Wallet, spent: ReceiptText, purse: WalletCards, out: ArrowUpRight, payee: Globe };

/** On a narrow screen money leaves the treasury on the left and every other place on the right, so no line crosses a box. */
function SpotNode({ data: { place, title, value, note, holds, isWide, onPick, isPicked } }: NodeProps<Spot>) {
  const enters = isWide || place === "base" || place === "purse" || place === "out" ? Position.Left : Position.Right;
  const leaves = isWide || place !== "treasury" ? Position.Right : Position.Left;
  return (
    <>
      {place !== "in" && <Handle type="target" position={enters} isConnectable={false} />}
      <button type="button" className={`spot ${place}${isWide ? "" : " row"}`} aria-pressed={holds && isPicked} title={holds ? "Trace this money" : "Show more addresses"} onClick={onPick}>
        <span className="spot-title"><Icon icon={holds ? ICONS[place] : UsersRound} size="sm" />{title}</span>
        <strong>{value}</strong>
        {note && <small>{note}</small>}
      </button>
      {["in", "treasury", "base", "purse"].includes(place) && <Handle type="source" position={leaves} isConnectable={false} />}
    </>
  );
}
const NODES = { spot: SpotNode };

/** On a narrower screen the whole map shrinks. */
const SMALLEST = 300;
const TONES = { "to-treasury": "var(--color-accent)", "to-base": "var(--color-warning)", "to-out": "var(--line)" };

/** `most`: how many addresses to show on each side before the rest become one group. */
function drawing(state: Live, list: Movement[], paid: Movement[], gone: bigint, width: number, most: number) {
  const isWide = width >= 820, { purse } = state;
  const isRefill = (m: Movement) => m.refill !== undefined, isFunding = (m: Movement) => m.out && m.other === purse?.address;

  const W = isWide ? 184 : Math.min(width, 520) - 40, H = isWide ? 92 : 62;
  const column = Math.max((width - W) / 3, W + 88), row = H + (isWide ? 24 : 14);
  type Item = { id: string; place: Place } & Omit<Spot["data"], "place" | "isWide">;
  const spots: Spot[] = [], edges: Edge[] = [];
  const add = ({ id, ...data }: Item, x: number, y: number) =>
    spots.push({ id, type: "spot", position: { x, y }, width: W, height: H, data: { ...data, isWide } });
  const join = (source: string, target: string, tone: keyof typeof TONES, { label, isMoving }: { label?: string; isMoving?: boolean } = {}) =>
    edges.push({
      id: `${source}-${target}`, source, target, className: tone, animated: isMoving, label: isWide ? label : undefined,
      markerEnd: { type: MarkerType.ArrowClosed, color: TONES[tone], width: 14, height: 14 },
      ...(!isWide && { type: "smoothstep", pathOptions: { offset: 14, borderRadius: 10 } }),
    });

  const sides = (place: "in" | "out" | "payee", all: Movement[], word: string): Item[] => {
    const { top, rest } = perAddress(all, most);
    return [
      ...top.map(({ other, sum, count }) => ({
        id: `${place}-${other}`, place, value: amount(sum), note: times(count, word),
        title: place === "payee" ? hostOf(all.findLast((m) => m.other === other)!) : other ? nameOf(other, state) : place === "in" ? "Created" : "Destroyed",
        address: other ?? undefined, link: stellar(state, other),
        holds: (m: Movement) => all.some(({ id }) => id === m.id) && m.other === other,
      })),
      ...(rest ? [{ id: `${place}-rest`, place, title: "Others", value: amount(rest.sum), note: `${rest.addresses} more addresses` }] : []),
    ];
  };
  const left = sides("in", list.filter((m) => !m.out), "deposit");
  const right = sides("out", list.filter((m) => m.out && !isRefill(m) && !isFunding(m)), "withdrawal");
  const payees = sides("payee", paid, "payment");
  if (!left.length) left.push({ id: "in-none", place: "in", title: "Deposits", value: amount(0n), note: "Nothing yet", holds: (m) => !m.out });

  const treasury: Item = {
    id: "treasury", place: "treasury", title: "Your treasury", value: amount(units(state.balance)), note: "On Stellar",
    address: state.treasury, link: stellar(state, state.treasury), holds: (m) => !m.paid,
  };
  const wallets = state.wallets.map((w) => {
    const coming = units(w.onTheWay), refills = list.filter((m) => m.refill === w.domain), sent = amount(total(refills));
    const item: Item = {
      id: `base-${w.domain}`, place: "base", title: `${w.name} wallet`, value: w.balance == null ? "Unknown" : amount(units(w.balance)),
      note: coming ? `${amount(coming)} on its way` : !refills.length ? "No refills yet" : isWide ? times(refills.length, "refill") : `${sent} refilled`,
      address: w.account, link: state.network === "testnet" ? chainOf(w.domain).explorer(w.account) : undefined,
      holds: (m) => m.refill === w.domain,
    };
    return { item, isMoving: coming > 0n, label: refills.length ? sent : undefined };
  });
  const funding = list.filter(isFunding);
  const pocket: Item[] = purse ? [{
    id: "purse", place: "purse", title: "Agent's purse", value: amount(units(purse.balance)),
    note: !funding.length ? "Nothing put in yet" : isWide ? times(funding.length, "top-up") : `${amount(total(funding))} put in`,
    address: purse.address, link: stellar(state, purse.address), holds: (m) => Boolean(m.paid) || m.other === purse.address,
  }] : [];
  const used: Item = {
    id: "spent", place: "spent", title: wallets.length === 1 ? `Spent on ${state.wallets[0].name}` : "Spent", value: amount(units(state.status.usage.returned) + gone),
    note: gone ? "Not all recorded yet" : "Recorded by you", holds: isRefill,
  };

  let height: number;
  if (isWide) {
    const second = [...wallets.map(({ item }) => item), ...pocket, ...right];
    const rows = Math.max(left.length, second.length, pocket.length && wallets.length + payees.length);
    const y = (i: number, count: number) => ((rows - count) / 2 + i) * row;
    // The payees start next to the purse, so they can need more rows than the column before them.
    const top = Math.min((rows - second.length) / 2, rows - wallets.length - Math.max(payees.length, 1)) * row;
    left.forEach((item, i) => add(item, 0, y(i, left.length)));
    add(treasury, column, y(0, 1));
    second.forEach((item, i) => add(item, column * 2, top + i * row));
    add(used, column * 3, top + ((wallets.length - 1) / 2) * row);
    payees.forEach((item, i) => add(item, column * 3, top + (wallets.length + i) * row));
    height = rows * row - (row - H);
  } else {
    // One below the other. What belongs together is next to each other.
    const all = [...left, treasury, ...right, ...pocket, ...payees, ...wallets.map(({ item }) => item), used];
    all.forEach((item, i) => add(item, (width - W) / 2, i * row));
    height = all.length * row;
  }
  const now = Date.now();
  /** Money that just moved is drawn moving. */
  const isNew = ({ holds }: Item) => [...list, ...paid].some((m) => now - m.at < 60_000 && holds?.(m));
  for (const item of left) join(item.id, "treasury", "to-treasury", { isMoving: isNew(item) });
  for (const item of right) join("treasury", item.id, "to-out", { isMoving: isNew(item) });
  for (const item of pocket) join("treasury", item.id, "to-out", { label: funding.length ? amount(total(funding)) : undefined, isMoving: funding.some((m) => now - m.at < 60_000) });
  for (const item of payees) join("purse", item.id, "to-out", { isMoving: isNew(item) });
  for (const { item, isMoving, label } of wallets) {
    join("treasury", item.id, "to-base", { label, isMoving: isMoving || isNew(item) });
    join(item.id, "spent", "to-out");
  }
  return { spots, edges, height, isWide };
}

export default function Flow() {
  const { state, gone } = useTreasury();
  const money = useMoney(state.balance);
  const [box, width] = useWidth<HTMLDivElement>();
  const map = useRef<HTMLDivElement>(null), flow = useRef<ReactFlowInstance<Spot> | null>(null);
  const [filter, setFilter] = useState("all");
  const [most, setMost] = useState(4);
  const [picked, setPicked] = useState<string>();
  /** Where the person put things. */
  const [moved, setMoved] = useState<Record<string, XYPosition>>({});
  const [isFull, setFull] = useState(false);

  const list = money?.list ?? [];
  const paid = useMemo(() => (state.purse?.payments ?? []).filter((p) => p.status === "paid").map((p, i): Movement => (
    { id: `paid-${p.at}-${i}`, hash: p.hash ?? "", at: p.at, amount: p.amount, out: true, other: p.payTo, paid: p.url }
  )), [state.purse]);
  const { spots, edges, height, isWide } = useMemo(
    () => drawing(state, list, paid, gone, Math.max(width, SMALLEST), most),
    [state, money, paid, gone, width, most],
  );
  const zoom = Math.min(1, width / SMALLEST);

  const chosen = spots.find((s) => s.id === picked);
  const path = chosen && trace(edges, chosen.id);
  const dim = (...ids: string[]) => (path && !ids.every((id) => path.has(id)) ? "dim" : "");
  const pick = (id: string) => (spots.find((s) => s.id === id)?.data.holds ? setPicked(id === picked ? undefined : id) : setMost(most + 8));
  const nodes = spots.map((s): Spot => (
    { ...s, position: moved[s.id] ?? s.position, className: dim(s.id), data: { ...s.data, isPicked: s.id === picked, onPick: () => pick(s.id) } }
  ));
  const shown = (chosen ? [...list, ...paid].filter(chosen.data.holds!) : list.filter((m) => filter === "all" || m.out === (filter === "out")))
    .sort((a, b) => b.at - a.at);

  /** A wide map is shown whole. A narrow one starts at the top in full size, or nobody could read it. */
  const show = () => void (isWide ? flow.current?.fitView({ padding: 0.04, maxZoom: 1 }) : flow.current?.setViewport({ x: 0, y: 4, zoom }));
  useEffect(() => setMoved({}), [isWide]);
  useEffect(() => {
    const frame = requestAnimationFrame(show);
    return () => cancelAnimationFrame(frame);
  }, [isWide, width, spots.length, isFull]);
  useEffect(() => {
    const look = () => setFull(document.fullscreenElement === map.current);
    document.addEventListener("fullscreenchange", look);
    return () => document.removeEventListener("fullscreenchange", look);
  }, []);

  return (
    <VStack gap={6}>
      <section className="group">
        <VStack gap={1}>
          <Heading level={2}>Where your money goes, in USDC</Heading>
          <About>
            {money ? `Read from the Stellar network, since ${new Date(money.since).toLocaleDateString("en", { day: "numeric", month: "long" })}. ` : "Reading the Stellar network. "}
            Drag and zoom the map. Choose a box to trace its money.
          </About>
        </VStack>
        <div ref={map} className="map">
          <div ref={box} className="flow" style={isFull ? undefined : { height: height * zoom + 52 }} role="group" aria-label="Map of your money: deposits, your treasury, your wallets, the agent's purse, spending and withdrawals. The list below has every payment.">
            {width > 0 && (
              <ReactFlow
                key={String(isWide)}
                nodes={nodes}
                edges={edges.map((e): Edge => ({ ...e, className: `${e.className} ${dim(e.source, e.target)}` }))}
                nodeTypes={NODES}
                onInit={(instance) => {
                  flow.current = instance;
                  show();
                }}
                onNodesChange={(changes) => {
                  for (const change of changes)
                    if (change.type === "position" && change.position) setMoved((all) => ({ ...all, [change.id]: change.position! }));
                }}
                // Every line ends or starts at the treasury, the purse or what was spent. Its other end says whose money it is.
                onEdgeClick={(_, { source, target }) => pick(target === "treasury" || target === "spent" ? source : target)}
                onPaneClick={() => setPicked(undefined)}
                minZoom={0.3}
                maxZoom={2.5}
                nodesConnectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                elementsSelectable={false}
                // Outside full screen the wheel scrolls the page. Pinching always zooms.
                zoomOnScroll={isFull}
                preventScrolling={isFull}
              >
                <Controls orientation="horizontal" position="bottom-left" showInteractive={false} onFitView={() => {
                  setMoved({});
                  requestAnimationFrame(() => void flow.current?.fitView({ padding: 0.04, maxZoom: 1, duration: 300 }));
                }}>
                  {document.fullscreenEnabled && (
                    <ControlButton title="Full screen" aria-label="Full screen" onClick={() => void (isFull ? document.exitFullscreen() : map.current?.requestFullscreen())}>
                      <Expand />
                    </ControlButton>
                  )}
                </Controls>
              </ReactFlow>
            )}
          </div>
          <div role="status">
            {chosen && (
              <VStack gap={2} className="tracing">
                <HStack justify="between" align="center" gap={3} wrap="wrap">
                  <Heading level={3}>{chosen.data.title}: {times(shown.length, "payment")}</Heading>
                  <Button label="Stop tracing" size="sm" onClick={() => setPicked(undefined)} />
                </HStack>
                {chosen.data.address && (
                  <HStack gap={2} align="center"><Address value={chosen.data.address} /><CopyButton value={chosen.data.address} isIcon /></HStack>
                )}
                {chosen.data.link && <Link href={chosen.data.link} isExternalLink hasUnderline>Follow it on a public explorer</Link>}
                {isFull && <Rows list={shown.slice(0, 20)} />}
              </VStack>
            )}
          </div>
        </div>
      </section>
      <VStack gap={3} as="section">
        <HStack justify="between" align="center" gap={3} wrap="wrap">
          <Heading level={2}>{chosen ? `Payments of ${chosen.data.title}` : "Money in and out"}</Heading>
          {chosen
            ? <Button label="Show all payments" size="sm" onClick={() => setPicked(undefined)} />
            : (
              <SegmentedControl label="Payments shown" value={filter} onChange={setFilter}>
                <SegmentedControlItem value="all" label="All" />
                <SegmentedControlItem value="in" label="In" />
                <SegmentedControlItem value="out" label="Out" />
              </SegmentedControl>
            )}
        </HStack>
        {money && !shown.length ? (
          <EmptyState
            title={list.length ? "Nothing here" : "No money has moved yet"}
            description={list.length ? "Choose something else to see its payments." : "Your first deposit shows up here."}
            isCompact
          />
        ) : <Payments list={shown.slice(0, 100)} />}
        {shown.length > 100 && <About>The newest 100 of {shown.length} payments.</About>}
      </VStack>
    </VStack>
  );
}

const hostOf = ({ paid }: Movement) => new URL(paid!).host;
const kind = (m: Movement) =>
  m.paid ? "Paid by the agent" : m.refill !== undefined ? `Refill to ${chainOf(m.refill).name}` : m.out ? "Withdrawal" : "Deposit";
const Kind = ({ of: m }: { of: Movement }) => (
  <HStack gap={2} align="center"><Icon icon={m.out ? ArrowUpRight : ArrowDownLeft} color="secondary" /><Text>{kind(m)}</Text></HStack>
);
const Sum = ({ of: m }: { of: Movement }) => <Text weight="semibold" hasTabularNumbers>{m.out ? "−" : "+"}{exact(units(m.amount))}</Text>;
function Who({ of: m }: { of: Movement }): ReactNode {
  const { state } = useTreasury();
  if (m.paid) return <Text>{hostOf(m)}</Text>;
  if (m.refill !== undefined) return <Text>Your {chainOf(m.refill).name} wallet</Text>;
  if (!m.other) return <Text color="secondary">{m.out ? "Destroyed" : "Created"}</Text>;
  const link = stellar(state, m.other);
  return link ? <Link href={link} isExternalLink hasUnderline>{nameOf(m.other, state)}</Link> : <Text>{nameOf(m.other, state)}</Text>;
}
const COLUMNS: TableColumn<Movement>[] = [
  { key: "kind", header: "What", renderCell: (m) => <Kind of={m} /> },
  { key: "amount", header: "Amount", renderCell: (m) => <Sum of={m} /> },
  { key: "other", header: "From or to", renderCell: (m) => <Who of={m} /> },
  { key: "at", header: "Time", width: proportional(0.9), renderCell: (m) => <When at={m.at} /> },
  { key: "hash", header: "Transaction", renderCell: (m) => <Tx hash={m.hash} /> },
];
const Rows = ({ list }: { list: Movement[] }) => (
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
);
const Payments = ({ list }: { list: Movement[] }) => (
  <>
    <div className="wide"><Table data={list} columns={COLUMNS} idKey="id" /></div>
    <div className="narrow"><Rows list={list} /></div>
  </>
);
