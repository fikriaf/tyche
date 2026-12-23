// The Settings page: how the dashboard behaves in this browser.
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Link } from "@astryxdesign/core/Link";
import { Selector } from "@astryxdesign/core/Selector";
import { Switch, type SwitchProps } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { AccountSettings } from "./account.tsx";
import { mayAlert, turnOnAlerts } from "./alerts.ts";
import { ConvertButton, currencies, RateNote } from "./convert.tsx";
import { useCurrency, useRates } from "./money.ts";
import { About, Address, CopyButton, explorer, Group, networkName, Row, useAct, useTreasury } from "./parts.tsx";
import { PasswordButton } from "./password.tsx";
import { change, useSettings } from "./settings.ts";
import { hasPassword, lock, units, walletWords } from "./treasury.ts";

const Choice = (props: SwitchProps) => (
  <div className="row"><Switch labelPosition="start" labelSpacing="spread" width="100%" {...props} /></div>
);

export function SettingsPage() {
  return (
    <VStack gap={5}>
      <AccountSettings />
      <Notifications />
      <Security />
      <Currency />
      <Display />
      <Details />
    </VStack>
  );
}

function Notifications() {
  const { refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const { alerts: wanted, alertOn } = useSettings();
  const alerts = wanted && mayAlert();
  const one = (kind: keyof typeof alertOn, label: string, description: string) => (
    <Choice
      label={label}
      description={description}
      value={alerts && alertOn[kind]}
      isDisabled={!alerts}
      onChange={(on) => change({ alertOn: { ...alertOn, [kind]: on } })}
    />
  );
  const where = walletWords(useTreasury().state);
  return (
    <Group title="Notifications" about={<About>News about your treasury while you are in another tab or app. Keep this page open in a tab.</About>}>
      <Choice
        label="Browser alerts"
        description="The browser asks for your permission first."
        value={alerts}
        isLoading={busy}
        onChange={(on) => (on ? void act(() => turnOnAlerts().then(() => change({ alerts: true }))) : change({ alerts: false }))}
      />
      {trouble && <div className="row">{trouble}</div>}
      {one("arrived", "A refill arrives", `USDC from your treasury reached your ${where}.`)}
      {one("stopped", "Refills stop", "A limit or an empty treasury keeps the agent from sending.")}
      {one("left", `Money leaves your ${where}`, "If it wasn't you, you can freeze transfers right away.")}
      <Choice label="Email alerts" description="Not available yet. This server can't send email." value={false} isDisabled />
    </Group>
  );
}

function Security() {
  const { mine, locked, refresh } = useTreasury();
  const isSet = hasPassword() && (mine || locked);
  return (
    <Group title="Security" about={<About>Two steps to move money: this browser, which holds your owner key, and a password only you know.</About>}>
      <Row
        label="Password for your key"
        note={isSet ? locked ? "On. Your key is locked." : "On. Your key is open until you close this page or leave it for 15 minutes."
          : mine ? "Off. Anyone who can use this browser can move your money."
          : "This browser does not hold the owner key."}
        end={
          <HStack gap={2} wrap="wrap">
            {isSet && mine && (
              <Button
                label="Lock now"
                size="sm"
                onClick={() => {
                  lock();
                  void refresh();
                }}
              />
            )}
            {locked ? <PasswordButton ask="open" refresh={refresh} isPrimary />
              : mine && <PasswordButton ask={isSet ? "remove" : "set"} refresh={refresh} isPrimary={!isSet} />}
          </HStack>
        }
      />
      <Row label="Key backup" note="The only way back if you lose this browser or forget the password." end={<Button label="Open Profile" size="sm" href="#profile" />} />
    </Group>
  );
}

function Currency() {
  const { state } = useTreasury();
  const rates = useRates();
  const { code } = useCurrency();
  return (
    <Group title="Currency" about={<About>Shows what your USDC is worth in the money you use every day.</About>}>
      {rates === undefined ? <Row label="Getting exchange rates" /> : rates ? (
        <>
          <div className="row">
            <Selector
              label="Also show amounts in"
              options={[{ value: "none", label: "USDC only" }, ...currencies(rates)]}
              value={rates.rates[code] ? code : "none"}
              onChange={(next) => change({ currency: next === "none" ? "" : next })}
              hasSearch
              width="100%"
            />
            <div className="end"><ConvertButton value={units(state.balance)} /></div>
          </div>
          <div className="row"><RateNote rates={rates} code={code} /></div>
        </>
      ) : (
        <Row label="No exchange rates right now" note="The server could not get them. It tries again every few minutes." />
      )}
    </Group>
  );
}

function Display() {
  const { vault, exactTimes } = useSettings();
  return (
    <Group title="Display">
      <Choice label="Show the 3D vault" description="Turn it off if this device is slow." value={vault} onChange={(on) => change({ vault: on })} />
      <Choice
        label="Show exact times"
        description="The date and time of a transfer instead of how long ago it was."
        value={exactTimes}
        onChange={(on) => change({ exactTimes: on })}
      />
    </Group>
  );
}

/** Hidden until asked for, so that a shared screen or a screenshot does not show it. */
function AddressRow({ label, value }: { label: string; value: string }) {
  const [isShown, setShown] = useState(false);
  const what = `${isShown ? "Hide" : "Show"} ${label}`;
  return (
    <Row
      label={label}
      end={
        <HStack gap={1}>
          <IconButton label={what} tooltip={what} icon={<Icon icon={isShown ? EyeOff : Eye} />} variant="ghost" size="sm" onClick={() => setShown(!isShown)} />
          <CopyButton value={value} isIcon what={label} />
        </HStack>
      }
    >
      {isShown ? <Address value={value} /> : <Text hasTabularNumbers>{`${value.slice(0, 4)}\u00a0****\u00a0${value.slice(-4)}`}</Text>}
    </Row>
  );
}

function Details() {
  const { state } = useTreasury();
  return (
    <Group title="Your treasury" about={<About>Limits and approved wallets are in <Link href="#rules" hasUnderline>Rules</Link>.</About>}>
      <Row label="Network"><Text>{networkName(state)}</Text></Row>
      <AddressRow label="Treasury address" value={state.treasury} />
      {state.wallets.map((w) => <AddressRow key={w.domain} label={`${w.name} wallet`} value={w.address} />)}
      <AddressRow label="USDC contract" value={state.status.usdc} />
      {state.network === "testnet" && (
        <div className="row"><Link href={explorer(state)} isExternalLink hasUnderline>View on Stellar Expert</Link></div>
      )}
    </Group>
  );
}
