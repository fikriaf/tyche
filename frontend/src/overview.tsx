// What the treasury holds, what the agent is doing, and the one thing to do next.
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { StatusDot, type StatusDotVariant } from "@astryxdesign/core/StatusDot";
import { Step, Stepper } from "@astryxdesign/core/Stepper";
import { proportional, Table, type TableColumn } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { Timestamp } from "@astryxdesign/core/Timestamp";
import { VStack } from "@astryxdesign/core/VStack";
import { usd } from "../../backend/src/treasury.ts";
import { BalanceChart } from "./chart.tsx";
import { ConvertButton } from "./convert.tsx";
import { agentNews, alarm, blockedBy, friendly, OUTSIDE } from "./news.ts";
import { About, AddUsdc, Address, Local, useAct, useTreasury } from "./parts.tsx";
import { useSettings } from "./settings.ts";
import { amount, api, exact, onItsWay, recordSpent, setApproved, units, type Live, type Transfer } from "./treasury.ts";
import { Vault } from "./vault.tsx";

export function Overview() {
  const { state, canAct, gone } = useTreasury();
  // One step at a time: first the approval, then the money.
  const next = !canAct || state.status.frozen ? null : !state.approved ? "approve" : units(state.balance) ? null : "fund";
  return (
    <VStack gap={6}>
      {next && <Next step={next} />}
      <Balances hasActions={next !== "fund"} />
      {/* Less than 1 USDC is mostly bridge fees, and matters only when it stops the refills. After a theft it was not the owner. */}
      {canAct && !alarm(state) && gone >= (blockedBy(state) === OUTSIDE ? 1n : 10_000_000n) && <Spent />}
      <BalanceChart />
      <div className="pair">
        <Agent />
        <Limits />
      </div>
      <Transfers />
    </VStack>
  );
}

function Next({ step }: { step: "approve" | "fund" }) {
  const { state, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const isNew = !state.transfers.length;
  return (
    <Card padding={5}>
      <VStack gap={5}>
        {isNew && (
          <Stepper activeStep={step === "approve" ? 1 : 2} label="Setting up your treasury">
            <Step step={0} label="Create your treasury" />
            <Step step={1} label="Approve your Base wallet" />
            <Step step={2} label="Add USDC" />
          </Stepper>
        )}
        {step === "fund" ? (
          <VStack gap={3}>
            <Heading level={2}>{isNew ? "Add USDC" : "Your treasury is empty"}</Heading>
            <AddUsdc />
          </VStack>
        ) : (
          <VStack gap={3} hAlign="start">
            <Heading level={2}>Approve your Base wallet</Heading>
            <Text as="p">The agent only sends to a wallet you approved. This is the one it will keep topped up:</Text>
            <Address value={state.baseWallet} />
            <Button
              label="Approve this wallet"
              variant="primary"
              isLoading={busy}
              onClick={() => act(() => setApproved(state, true), "Base wallet approved.")}
            />
            {trouble}
          </VStack>
        )}
      </VStack>
    </Card>
  );
}

/** Money left the Base wallet. The treasury can't see why, so the owner says whether it was them. */
function Spent() {
  const { state, gone, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const stopped = blockedBy(state) === OUTSIDE;
  return (
    <Card padding={5}>
      <VStack gap={3}>
        <HStack justify="between" align="center" gap={4} wrap="wrap">
          <VStack gap={1} className="spent">
            <Heading level={2}>Did you spend {exact(gone)} on Base?</Heading>
            <About>
              It has left your Base wallet, bridge fees included.{" "}
              {stopped ? "Refills have stopped until you record it." : "Record it to make room for more refills."}{" "}
              {state.status.frozen ? "If it wasn't you, keep transfers frozen." : "If it wasn't you, freeze transfers."}
            </About>
          </VStack>
          <Button
            label="Yes, record it"
            variant={stopped ? "primary" : "secondary"}
            isLoading={busy}
            onClick={() => act(() => recordSpent(state, gone), `Recorded ${exact(gone)} as spent.`)}
          />
        </HStack>
        {trouble}
      </VStack>
    </Card>
  );
}

function Balances({ hasActions }: { hasActions: boolean }) {
  const { state } = useTreasury();
  const { vault } = useSettings();
  const safe = units(state.balance), remote = units(state.remote), known = state.remote !== null;
  const coming = onItsWay(state);
  const note = !known ? "Can't read the Base balance right now."
    : state.transfers.some((t) => t.status === "undelivered") ? "Circle did not deliver a refill. See Agent below."
    : coming ? `${usd(coming)} on its way.`
    : state.status.frozen ? "No refills while transfers are frozen."
    : !state.approved ? "No refills until you approve it."
    : !safe ? "No refills until you add USDC."
    : blockedBy(state) ? "Refills are stopped for now."
    : "Your agent keeps it topped up.";
  return (
    <section className={vault ? "money" : "money plain"} aria-label="Balances">
      <VStack gap={1}>
        <Heading level={4} accessibilityLevel={2} color="secondary" weight="normal">Treasury on Stellar</Heading>
        <Balance value={amount(safe)} />
        <HStack gap={2} align="center" wrap="wrap"><Local value={safe} /><ConvertButton value={safe} /></HStack>
        <About>Only your owner key can withdraw it.</About>
        {hasActions && (
          <div className="actions">
            <Button label="Add USDC" href="#funds/add" />
            <Button label="Withdraw" href="#funds/withdraw" />
          </div>
        )}
      </VStack>
      {vault && <Vault state={state} />}
      <VStack gap={1} className="base">
        <Heading level={4} accessibilityLevel={2} color="secondary" weight="normal">Your wallet on Base</Heading>
        <Balance value={known ? amount(remote) : null} />
        {known && <Local value={remote} />}
        <About>{note}</About>
      </VStack>
      {known && safe + coming + remote > 0n && (
        <div className="split" aria-hidden="true">
          {[safe, coming, remote].map((share, i) => share > 0n && (
            <i key={i} className={["safe", "coming", "out"][i]} style={{ flexGrow: Number(share) }} />
          ))}
        </div>
      )}
    </section>
  );
}
const Balance = ({ value }: { value: string | null }) => (
  <Text as="p" display="block" type="display-2" hasTabularNumbers className="balance">
    {value ?? "Unknown"}{value && <Text type="large" color="secondary"> USDC</Text>}
  </Text>
);

function Agent() {
  const { state, gone, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const { says, next, last, blocked } = agentNews(state);
  const floor = units(state.floor), { ai, approved } = state;
  const canSpend = units(state.remote) >= 400_000_000n;
  return (
    <Card padding={5}>
      <VStack gap={4} hAlign="start">
        <Heading level={2}>Agent</Heading>
        <Text as="p" display="block" type="large" weight="medium" role="status">{says}</Text>
        <MetadataList label={{ position: "start", width: "7rem" }}>
          <MetadataListItem label="Last refill">
            {last ? <Text>{usd(units(last.amount))}, <When at={last.at} /></Text> : <Text>None yet</Text>}
          </MetadataListItem>
          <MetadataListItem label="Next refill">
            <Text>{next}</Text>
          </MetadataListItem>
          <MetadataListItem label="Refill rule">
            <Text>Below {amount(floor)}, back up to {usd(units(state.target))}</Text>
          </MetadataListItem>
          <MetadataListItem label="Amount set by">
            <Text>{ai ?? "A fixed rule"}, inside your limits</Text>
          </MetadataListItem>
        </MetadataList>
        {blocked?.startsWith("a key") && <Button label="Change the agent's key" href="#access" />}
        {blocked?.includes("limit") && (blocked !== OUTSIDE
          ? <Button label="Change limits" href="#rules" />
          : !gone && <Button label="Record spent money" href="#funds/record" />)}
        {state.network === "local" && (approved || canSpend) && (
          <Button
            label="Spend 40 USDC from the Base wallet"
            isLoading={busy}
            isDisabled={!canSpend}
            tooltip="Only on the local network, to see a refill."
            onClick={() => act(() => api("demo/spend", { amount: 40 }), "Spent 40 USDC from the Base wallet.")}
          />
        )}
        {trouble}
      </VStack>
    </Card>
  );
}

function Limits() {
  const { state } = useTreasury();
  const { policy, usage } = state.status;
  const exposure = units(usage.exposure), remote = units(state.remote);
  const there = remote < exposure ? remote : exposure;
  return (
    <Card padding={5}>
      <VStack gap={4}>
        <HStack justify="between" align="center" gap={2} wrap="wrap">
          <Heading level={2}>Agent limits, in USDC</Heading>
          <Link href="#rules" hasUnderline>Change limits</Link>
        </HStack>
        <Meter label="Sent today" used={units(usage.sent_today)} limit={units(policy.per_day)} note="Resets at midnight UTC." />
        <Meter
          label="Outside Stellar"
          used={exposure}
          limit={units(policy.max_exposure)}
          note={!exposure ? "Nothing is counted as outside."
            : state.remote === null ? "Can't tell how much is still on Base."
            : there === exposure ? "All of it is on Base."
            : `${amount(there)} of it is on Base. ${amount(exposure - there)} is spent or on its way.`}
          isGold
        />
      </VStack>
    </Card>
  );
}

function Meter({ label, used, limit, note, isGold }: { label: string; used: bigint; limit: bigint; note: string; isGold?: boolean }) {
  const full = used >= limit;
  return (
    <VStack gap={1}>
      <ProgressBar
        label={label}
        value={full ? 1 : Number((used * 1000n) / limit) / 1000}
        max={1}
        variant={full ? "error" : isGold ? "warning" : "neutral"}
        hasValueLabel
        formatValueLabel={() => `${amount(used)} of ${amount(limit)}`}
      />
      <Text type="supporting" color="secondary">{full ? `Limit reached. ${note}` : note}</Text>
    </VStack>
  );
}

// ---------- transfers ----------

const STATUS: Record<string, [words: string, look: StatusDotVariant]> = {
  sending: ["Sending", "neutral"],
  burned: ["On its way to Base", "warning"],
  undelivered: ["Left Stellar, but Circle did not deliver it", "error"],
  arrived: ["Arrived on Base", "success"],
  failed: ["Failed, nothing moved", "error"],
};
const Status = ({ of: { status } }: { of: Transfer }) => {
  const [words, look] = STATUS[status] ?? [status, "neutral"];
  return (
    <HStack gap={2} align="center">
      <span aria-hidden="true"><StatusDot variant={look} label="" isPulsing={status === "sending" || status === "burned"} /></span>
      <Text>{words}</Text>
    </HStack>
  );
};
export const When = ({ at, isSmall }: { at: number; isSmall?: boolean }) => (
  <Timestamp
    value={new Date(at).toISOString()}
    format={useSettings().exactTimes ? "date_time" : "auto"}
    type={isSmall ? "supporting" : "body"}
    isLive
  />
);
/** The fixed rule's own words need no name next to them. What a model wrote does. */
const why = (t: Transfer) => t.by === "ai" ? `AI model: ${t.why}`
  : `${friendly(t.why).replace(/^Base has/, "Base had").replace("; capped by", ". Capped by")}.`;
export const Tx = ({ hash, isSmall }: { hash: string; isSmall?: boolean }) => {
  const type = isSmall ? "supporting" : "body";
  const short = `${hash.slice(0, 6)}…${hash.slice(-6)}`;
  return useTreasury().state.network === "testnet"
    ? <Link href={`https://stellar.expert/explorer/testnet/tx/${hash}`} type={type} isExternalLink hasUnderline>{short}</Link>
    : <Text type={type} color="secondary">{short}</Text>;
};

const COLUMNS: TableColumn<Transfer>[] = [
  { key: "amount", header: "Amount", renderCell: (t) => <Text weight="semibold" hasTabularNumbers>{usd(units(t.amount))}</Text> },
  { key: "status", header: "Status", renderCell: (t) => <Status of={t} /> },
  { key: "why", header: "Reason", width: proportional(2), renderCell: (t) => <Text color="secondary">{why(t)}</Text> },
  { key: "at", header: "Time", width: proportional(0.9), renderCell: (t) => <When at={t.at} /> },
  { key: "hash", header: "Transaction", renderCell: (t) => <Tx hash={t.hash} /> },
];

function Transfers() {
  const { state: { transfers, approved } } = useTreasury();
  return (
    <Card padding={5}><VStack gap={3}>
      {/* The server sends the last 20. */}
      <Heading level={2}>{transfers.length < 20 ? "Transfers to Base" : "Last 20 transfers to Base"}</Heading>
      {!transfers.length ? (
        <EmptyState
          title="No transfers yet"
          description={approved
            ? "When your Base wallet runs low, the refill shows up here."
            : "Approve your Base wallet and the agent can start."}
          isCompact
        />
      ) : (
        <>
          <div className="wide"><Table data={transfers} columns={COLUMNS} idKey="hash" /></div>
          <div className="narrow">
            <List hasDividers edge="flush">
              {transfers.map((t) => (
                <ListItem
                  key={t.hash}
                  label={
                    <HStack justify="between" align="center" gap={3}>
                      <Text weight="semibold" hasTabularNumbers>{usd(units(t.amount))}</Text>
                      <When at={t.at} isSmall />
                    </HStack>
                  }
                  description={
                    <VStack gap={1}>
                      <HStack justify="between" align="center" gap={3}>
                        <Status of={t} />
                        <Tx hash={t.hash} isSmall />
                      </HStack>
                      <Text type="supporting" color="secondary">{why(t)}</Text>
                    </VStack>
                  }
                />
              ))}
            </List>
          </div>
        </>
      )}
    </VStack></Card>
  );
}
