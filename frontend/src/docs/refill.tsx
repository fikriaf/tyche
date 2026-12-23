// Lets a reader ask the agent's own rule what it would do.
import { useState } from "react";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { decide } from "../../../backend/src/rule.ts";
import { USDC, usd } from "../../../backend/src/treasury.ts";

const ASK = [
  ["remote", "On Base now"],
  ["today", "Sent today"],
  ["outside", "Outside now"],
  ["treasury", "In the treasury"],
] as const;
type Name = (typeof ASK)[number][0];

export default function Refill() {
  const [typed, setTyped] = useState<Record<Name, string>>({ remote: "30", today: "70", outside: "100", treasury: "1000" });
  const isAmount = (name: Name) => /^\d{1,9}(\.\d{1,6})?$/.test(typed[name].trim());
  const units = (name: Name) => BigInt(Math.round(Number(typed[name]) * 1e6)) * 10n;
  const isWhole = ASK.every(([name]) => isAmount(name));
  const answer = isWhole && decide({
    name: "Base", floor: 50n * USDC, target: 100n * USDC, remote: units("remote"), inFlight: 0n, treasury: units("treasury"), fee: USDC / 5n,
    policy: { per_transfer: 100n * USDC, per_day: 250n * USDC, max_exposure: 400n * USDC, max_fee: USDC },
    usage: { sent_today: units("today"), exposure: units("outside") }, frozen: false, approved: true,
  });
  return (
    <div className="refill">
      <div className="asked">
        {ASK.map(([name, label]) => (
          <TextInput
            key={name}
            label={label}
            value={typed[name]}
            onChange={(value) => setTyped({ ...typed, [name]: value })}
            inputMode="decimal"
            autoComplete="off"
            width="100%"
            status={isAmount(name) ? undefined : { type: "error", message: "Enter an amount like 25 or 25.50." }}
          />
        ))}
      </div>
      <output>
        <Text display="block" weight="semibold">
          {!answer ? "Fill in all four amounts." : answer.send ? `The agent sends ${usd(answer.amount)}` : answer.why.startsWith("Base needs money") ? "The agent is stopped" : "The agent waits"}
        </Text>
        {answer && <Text color="secondary" display="block">{answer.why.replace("exposure limit", "limit for money outside")}.</Text>}
      </output>
    </div>
  );
}
