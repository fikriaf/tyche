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
import { usd } from "../../backend/src/agent.ts";
import { About, AddUsdc, Address, amount, exact, useAct, useTreasury } from "./parts.tsx";
import { api, onItsWay, recordSpent, setApproved, units, type Live, type Transfer } from "./treasury.ts";
import { Vault } from "./vault.tsx";

export function Overview() {
  const { state, mine, gone } = useTreasury();
  // One step at a time: first the approval, then the money.
  const next = !mine || state.status.frozen ? null : !state.approved ? "approve" : units(state.balance) ? null : "fund";
  return (
    <VStack gap={6}>
      {next && <Next step={next} />}
      <Balances hasActions={next !== "fund"} />
      {/* Less than 1 USDC is mostly bridge fees, and matters only when it stops the refills. */}
      {mine && gone >= (blockedBy(state) === OUTSIDE ? 1n : 10_000_000n) && <Spent />}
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
  const safe = units(state.balance), remote = units(state.remote), known = state.remote !== null;
  const coming = onItsWay(state);
  const note = !known ? "Can't read the Base balance right now."
    : coming ? `${usd(coming)} on its way.`
    : state.status.frozen ? "No refills while transfers are frozen."
    : !state.approved ? "No refills until you approve it."
    : !safe ? "No refills until you add USDC."
    : blockedBy(state) ? "Refills are stopped for now."
    : "Your agent keeps it topped up.";
  return (
    <section className="money" aria-label="Balances">
      <VStack gap={1}>
        <Heading level={4} accessibilityLevel={2} color="secondary" weight="normal">Treasury on Stellar</Heading>
        <Balance value={amount(safe)} />
        <About>Only your owner key can withdraw it.</About>
        {hasActions && (
          <HStack gap={2} wrap="wrap" className="actions">
            <Button label="Add USDC" href="#funds/add" />
            <Button label="Withdraw" href="#funds/withdraw" />
          </HStack>
        )}
      </VStack>
      <Vault state={state} />
      <VStack gap={1}>
        <Heading level={4} accessibilityLevel={2} color="secondary" weight="normal">Your wallet on Base</Heading>
        <Balance value={known ? amount(remote) : null} />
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

/** The server says "exposure" and "floor". This page says "outside at once" and just the amount. */
const friendly = (why: string) => why
  .replace("the exposure limit", OUTSIDE)
  .replace(/the ([\d.,]+ USDC) floor/, "$1");
const OUTSIDE = "the limit for money outside at once";
/** What keeps the agent from a refill that Base needs, in the words of friendly(). */
export const blockedBy = ({ thought, status, approved }: Live) =>
  status.frozen || !approved ? undefined : friendly(thought).match(/^Base needs money but (.+) leaves only/)?.[1];

function Agent() {
  const { state, gone, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const { thought, approved, transfers, ai, status: { frozen } } = state;
  const floor = units(state.floor), remote = units(state.remote), coming = onItsWay(state), empty = !units(state.balance);
  const left = remote + coming - floor;
  const blocked = blockedBy(state);
  // The agent looks every few seconds, so its last words can be older than the owner's last action.
  const stale = /^(Waiting for a treasury|The owner froze|The Base wallet is not approved|Transfers are frozen)/.test(thought);
  const says = frozen ? "Stopped while transfers are frozen."
    : !approved ? "Waiting for an approved wallet."
    : coming ? `Sending ${usd(coming)} to Base.`
    : empty ? "Your treasury is empty. Add USDC and the agent can start."
    : stale ? "Checking the Base wallet."
    : blocked === "the treasury balance" ? "Your treasury is almost empty. Add USDC for the next refill."
    : blocked ? `Refills are stopped by ${blocked}.`
    : /above the .+ floor$/.test(thought) ? "Your Base wallet has enough for now."
    : friendly(thought);
  const next = frozen ? "After you unfreeze transfers"
    : !approved ? "After you approve your Base wallet"
    : empty || blocked === "the treasury balance" ? "After you add USDC"
    : blocked === "today's limit" ? "After midnight UTC, or when you raise the daily limit"
    : blocked === OUTSIDE ? "After you record spent money, or raise the limit"
    : blocked === "the per-transfer limit" ? "After you raise the limit per transfer"
    : state.remote === null ? `When Base drops below ${usd(floor)}`
    : left < 0n ? "As soon as the agent can"
    : left > 0n ? `After another ${usd(left)} is spent`
    : "The next time you spend";
  const last = transfers.find((t) => t.status !== "failed");
  const canSpend = remote >= 400_000_000n;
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
const When = ({ at }: { at: number }) => <Timestamp value={new Date(at).toISOString()} type="body" isLive />;
const why = (t: Transfer) => `${t.by === "ai" ? "AI model" : "Fixed rule"}: ${friendly(t.why)}`;
const Tx = ({ hash }: { hash: string }) => {
  const short = `${hash.slice(0, 6)}…${hash.slice(-6)}`;
  return useTreasury().state.network === "testnet"
    ? <Link href={`https://stellar.expert/explorer/testnet/tx/${hash}`} isExternalLink hasUnderline>{short}</Link>
    : <Text color="secondary">{short}</Text>;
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
    <VStack gap={3} as="section">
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
                  align="start"
                  label={<Text weight="semibold" hasTabularNumbers>{usd(units(t.amount))}</Text>}
                  description={
                    <VStack gap={1}>
                      <Status of={t} />
                      <Text type="supporting" color="secondary">{why(t)}</Text>
                      <Tx hash={t.hash} />
                    </VStack>
                  }
                  endContent={<When at={t.at} />}
                />
              ))}
            </List>
          </div>
        </>
      )}
    </VStack>
  );
}
