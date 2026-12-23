// The treasury balance over time. D3 works out the shapes and React draws them.
import { useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Link } from "@astryxdesign/core/Link";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { bisector, max } from "d3-array";
import { scaleLinear, scaleTime } from "d3-scale";
import { area, curveStepAfter, line } from "d3-shape";
import { balanceOverTime, from, useMoney, type Point } from "./money.ts";
import { About, useTreasury, useWidth } from "./parts.tsx";
import { chainOf } from "../../backend/src/chains.ts";
import { exact, units } from "./treasury.ts";

const DAY = 86_400_000;
const RANGES = { "24 hours": DAY, "7 days": 7 * DAY, "30 days": 30 * DAY };
type Range = keyof typeof RANGES;

export function BalanceChart() {
  const { state } = useTreasury();
  const money = useMoney(state.balance);
  const [range, setRange] = useState<Range>("7 days");
  const points = useMemo(() => money && balanceOverTime(money, Date.now()), [money]);
  if (!points || !money?.list.length) return null; // Before the first money there is nothing to draw.
  const start = Date.now() - RANGES[range];
  const age = Date.now() - points[0].at;
  // A longer range than the history would show the same line again.
  const ranges = (Object.keys(RANGES) as Range[]).filter((name, i, all) => !i || age > RANGES[all[i - 1]]);
  const shown = from(points, start);
  return (
    <section className="group">
      <HStack justify="between" align="center" gap={3} wrap="wrap">
        <VStack gap={1}>
          <Heading level={2}>Treasury balance</Heading>
          <About>
            {shown[0].at > start
              ? `Since ${new Date(shown[0].at).toLocaleDateString("en", { day: "numeric", month: "long" })}. `
              : ""}
            <Link href="#flow" hasUnderline>See what came in and went out</Link>
          </About>
        </VStack>
        {ranges.length > 1 && (
          <SegmentedControl label="Time shown" value={ranges.includes(range) ? range : ranges.at(-1)!} onChange={(next) => setRange(next as Range)}>
            {ranges.map((name) => <SegmentedControlItem key={name} value={name} label={name} />)}
          </SegmentedControl>
        )}
      </HStack>
      <Line points={shown} />
    </section>
  );
}

const HEIGHT = 220, TOP = 12, BOTTOM = 28, LEFT = 56, RIGHT = 8;
const dollars = (value: bigint) => Number(value) / 1e7;
const nearest = bisector((p: Point) => p.at);

function Line({ points }: { points: Point[] }) {
  const [box, width] = useWidth<HTMLDivElement>();
  /** A moment under the pointer, or a change picked with the arrow keys. */
  const [at, setAt] = useState<number>();
  const start = points[0].at, end = points.at(-1)!.at;
  const x = scaleTime([start, end], [LEFT, Math.max(width - RIGHT, LEFT + 1)]);
  const y = scaleLinear([0, max(points, (p) => dollars(p.balance)) || 1], [HEIGHT - BOTTOM, TOP]).nice(3);
  const shape = { x: (p: Point) => x(p.at), y: (p: Point) => y(dollars(p.balance)) };
  const isShort = end - start < 2 * DAY;
  const tick = (date: Date) => date.toLocaleString("en", isShort ? { hour: "2-digit", minute: "2-digit", hour12: false } : { day: "numeric", month: "short" });
  // One label per day at most, or the same date shows twice.
  const ticks = x.ticks(Math.min(6, Math.max(2, Math.floor(width / 110)))).filter((date, i, all) => !i || tick(date) !== tick(all[i - 1]));

  const spot = at === undefined ? undefined : points[Math.max(0, nearest.right(points, at) - 1)];
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const moment = x.invert(event.clientX - event.currentTarget.getBoundingClientRect().left).getTime();
    setAt(Math.min(end, Math.max(start, moment)));
  };
  function step(event: KeyboardEvent) {
    const way = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!way) return;
    event.preventDefault();
    const now = at === undefined ? (way > 0 ? -1 : points.length) : points.indexOf(spot!);
    setAt(points[Math.min(points.length - 1, Math.max(0, now + way))].at);
  }
  const tipX = at === undefined ? 0 : x(at);
  return (
    <div
      ref={box}
      className="chart"
      tabIndex={0}
      role="group"
      aria-label={`Treasury balance, now ${exact(points.at(-1)!.balance)}. Use the left and right arrow keys to read each change.`}
      onKeyDown={step}
      onBlur={() => setAt(undefined)}
    >
      {width > 0 && (
        <svg width={width} height={HEIGHT} aria-hidden="true" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(undefined)}>
          {y.ticks(3).map((value) => (
            <g key={value}>
              <line className="grid" x1={LEFT} x2={width - RIGHT} y1={y(value)} y2={y(value)} />
              <text x={LEFT - 10} y={y(value)} dy="0.32em" textAnchor="end">{value.toLocaleString("en", { notation: value >= 10_000 ? "compact" : "standard" })}</text>
            </g>
          ))}
          {ticks.map((date) => (
            <text key={+date} x={x(date)} y={HEIGHT - 6} textAnchor={x(date) > width - 30 ? "end" : "middle"}>{tick(date)}</text>
          ))}
          <path className="fill" d={area<Point>().x(shape.x).y0(y(0)).y1(shape.y).curve(curveStepAfter)(points)!} />
          <path className="line" d={line<Point>().x(shape.x).y(shape.y).curve(curveStepAfter)(points)!} />
          <circle className="dot" cx={x(end)} cy={shape.y(points.at(-1)!)} r="4" />
          {spot && (
            <>
              <line className="cross" x1={tipX} x2={tipX} y1={TOP} y2={HEIGHT - BOTTOM} />
              <circle className="dot" cx={tipX} cy={shape.y(spot)} r="5" />
            </>
          )}
        </svg>
      )}
      <div className="tip" role="status" hidden={!spot} style={tipX > width / 2 ? { right: width - tipX + 12 } : { left: tipX + 12 }}>
        {spot && (
          <>
            <Text weight="semibold" display="block" hasTabularNumbers>{exact(spot.balance)}</Text>
            <Text type="supporting" color="secondary" display="block">
              {new Date(at!).toLocaleString("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}
            </Text>
            {spot.move && (
              <Text type="supporting" display="block">
                {spot.move.out ? "−" : "+"}{exact(units(spot.move.amount))} {spot.move.refill !== undefined ? `sent to ${chainOf(spot.move.refill).name}` : spot.move.out ? "withdrawn" : "came in"}{at !== spot.move.at && ", the last change"}
              </Text>
            )}
          </>
        )}
      </div>
    </div>
  );
}
