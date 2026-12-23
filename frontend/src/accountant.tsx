// The accountant on the overview: what came in, what it cost and what is left, in words and as a small statement.
import { useEffect, useState } from "react";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import type { Books, Period } from "../../backend/src/accountant.ts";
import { useMoney } from "./money.ts";
import { About, useTreasury } from "./parts.tsx";
import { useSettings } from "./settings.ts";
import { amount, api, units } from "./treasury.ts";

interface Report {
  books?: { [figure in Exclude<keyof Books, "from" | "to" | "daysLeft">]: string } & Pick<Books, "from" | "to" | "daysLeft">;
  text?: string;
  by?: "ai" | "rule";
  isWriting?: boolean;
}

const PERIODS: Record<Period, string> = { day: "24 hours", month: "This month", last: "Last month" };
const monthStart = (back = 0) => new Date(new Date().getFullYear(), new Date().getMonth() - back, 1).getTime();
const span: Record<Period, () => string> = {
  day: () => `from=${Date.now() - 86_400_000}`,
  month: () => `from=${monthStart()}`,
  last: () => `from=${monthStart(1)}&to=${monthStart()}`,
};

function useReport(period: Period, change: string) {
  const [report, setReport] = useState<Report>();
  useEffect(() => {
    let timer = 0, isOver = false;
    async function ask() {
      const next = await api<Report>(`report?period=${period}&${span[period]()}`).catch(() => undefined);
      if (isOver) return;
      if (next) setReport(next);
      timer = window.setTimeout(ask, !next ? 10_000 : next.isWriting ? 3_000 : 600_000);
    }
    void ask();
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [period, change]);
  return report;
}

const greeting = (hour = new Date().getHours()) => `Good ${hour < 4 || hour >= 18 ? "evening" : hour < 12 ? "morning" : "afternoon"}`;
const day = (at: number) => new Date(at).toLocaleDateString("en", { day: "numeric", month: "long" });

export function Accountant() {
  const { state } = useTreasury();
  const { name } = useSettings();
  const [period, setPeriod] = useState<Period>("month");
  const money = useMoney(state.balance);
  const report = useReport(period, `${state.balance} ${state.purse?.payments.filter((p) => p.status === "paid").length}`);
  // Before the first money there is nothing to explain.
  if (!money?.list.length || !report?.books || !report.text) return null;
  const { books: b, text, by, isWriting } = report;
  const periods = (Object.keys(PERIODS) as Period[]).filter((p) => p !== "last" || money.since < monthStart());
  const toPurse = units(b.toPurse);
  return (
    <section className="group">
      <HStack justify="between" align="center" gap={3} wrap="wrap">
        <VStack gap={1}>
          <Heading level={2}>{greeting()}{name && `, ${name}`}</Heading>
          <About>Your accountant on {period === "last" ? "last month" : period === "day" ? "the last 24 hours" : `the time since ${day(b.from)}`}.</About>
        </VStack>
        <SegmentedControl label="Period" value={period} onChange={(next) => setPeriod(next as Period)}>
          {periods.map((p) => <SegmentedControlItem key={p} value={p} label={PERIODS[p]} />)}
        </SegmentedControl>
      </HStack>
      <VStack gap={2} className="told">
        <Text as="p" display="block" aria-live="polite">{text}</Text>
        <Text type="supporting" color="secondary" display="block">
          {by === "ai" ? `Written by ${state.ai}. Every amount in it was checked against the figures below.`
            : isWriting ? "Your AI accountant is still writing. Until then this is the short version."
            : state.ai ? "The AI model gave no usable answer, so this is written by a fixed rule."
            : "Written by a fixed rule, because this server has no AI model."}
        </Text>
      </VStack>
      <div className="pair sheets">
        <Statement title="Treasury, in USDC" end="In it at the end" total={units(b.closing)} rows={[
          ["In it at the start", units(b.opening), true],
          ["Came in", units(b.cameIn)],
          ["Refills to your wallets", -units(b.refills)],
          [toPurse < 0n ? "Back from the agent's purse" : "To the agent's purse", -toPurse],
          ["Withdrawn", -units(b.withdrawn)],
        ]} />
        <Statement title="Gain or loss, in USDC" end="Result" total={units(b.result)} isSigned rows={[
          ["Came in", units(b.cameIn)],
          ["Withdrawn", -units(b.withdrawn)],
          ["Bridge fees, at most", -units(b.fees)],
          ["Web services", -units(b.bought)],
        ]} />
      </div>
      <About>
        Only you know whether money that came in was earned or your own deposit, and whether a withdrawal went to
        yourself. What your wallets spend on other chains is not in here, because the treasury can't see it.
      </About>
    </section>
  );
}

type Line = [label: string, value: bigint, isBalance?: boolean];
const signed = (value: bigint) => (value ? `${value < 0n ? "−" : "+"}${amount(value < 0n ? -value : value)}` : amount(0n));
function Statement({ title, rows, end, total, isSigned }: { title: string; rows: Line[]; end: string; total: bigint; isSigned?: boolean }) {
  return (
    <table className="facts sums">
      <caption><Text weight="semibold">{title}</Text></caption>
      <tbody>
        {rows.filter(([, value], i) => !i || value).map(([label, value, isBalance]) => (
          <tr key={label}><th scope="row">{label}</th><td>{isBalance ? amount(value) : signed(value)}</td></tr>
        ))}
      </tbody>
      <tfoot><tr><th scope="row">{end}</th><td>{isSigned ? signed(total) : amount(total)}</td></tr></tfoot>
    </table>
  );
}
