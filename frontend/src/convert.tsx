// USDC in the money people think in. For looking only: nothing here trades or moves anything.
import { useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent } from "@astryxdesign/core/Layout";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { currencyName, inCurrency, number, useCurrency, useRates, type Rates } from "./money.ts";
import { AmountInput } from "./parts.tsx";
import { plain } from "./treasury.ts";

export const currencies = (rates: Rates) =>
  Object.keys(rates.rates).sort().map((code) => ({ value: code, label: `${code}, ${currencyName(code)}` }));

export const RateNote = ({ rates, code }: { rates: Rates; code: string }) => (
  <Text type="supporting" color="secondary" display="block">
    {rates.rates[code] && `1 USDC is about ${inCurrency(1, code, rates.rates[code])}. `}
    We count 1 USDC as 1 US dollar and use the European Central Bank's rate of{" "}
    {new Date(rates.date).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" })}. Banks and exchanges use their own.
  </Text>
);

const short = (value: number, digits: number) => value.toLocaleString("en-US", { maximumFractionDigits: digits });

export function ConvertButton({ value }: { value: bigint }) {
  const [isOpen, setOpen] = useState(false);
  const rates = useRates();
  if (!rates) return null;
  return (
    <>
      <Button label="Convert" size="sm" variant="ghost" className="convert" onClick={() => setOpen(true)} />
      <Dialog isOpen={isOpen} onOpenChange={() => setOpen(false)} width={440}>
        <Layout
          height="auto"
          header={<DialogHeader title="Convert USDC" hasDivider={false} />}
          content={<LayoutContent>{isOpen && <Converter rates={rates} start={plain(value - (value % 100_000n))} />}</LayoutContent>}
        />
      </Dialog>
    </>
  );
}

function Converter({ rates, start }: { rates: Rates; start: string }) {
  const own = useCurrency().code;
  const [code, setCode] = useState(rates.rates[own] ? own : "EUR");
  // Only what the person typed is kept. The other side follows from it.
  const [typed, setTyped] = useState({ text: start === "0" ? "100" : start, isUsdc: true });
  const rate = rates.rates[code], value = number(typed.text);
  const other = value === null ? "" : typed.isUsdc ? short(value * rate, rate > 50 ? 0 : 2) : short(value / rate, 2);
  // The side that was worked out has our own commas. They go once someone edits it.
  const edit = (text: string, isUsdc: boolean) => setTyped({ text: isUsdc === typed.isUsdc ? text : text.replaceAll(",", ""), isUsdc });
  const wrong = typed.text && value === null ? { type: "error" as const, message: "Enter a number like 25 or 25.50, with a dot." } : undefined;
  return (
    <VStack gap={4}>
      <AmountInput
        label="USDC"
        size="lg"
        value={typed.isUsdc ? typed.text : other}
        onChange={(text) => edit(text, true)}
        status={typed.isUsdc ? wrong : undefined}
      />
      <Selector label="Currency" options={currencies(rates)} value={code} onChange={(next) => setCode(next)} hasSearch width="100%" />
      <AmountInput
        label={currencyName(code)}
        size="lg"
        value={typed.isUsdc ? other : typed.text}
        onChange={(text) => edit(text, false)}
        status={typed.isUsdc ? undefined : wrong}
      />
      <RateNote rates={rates} code={code} />
    </VStack>
  );
}
