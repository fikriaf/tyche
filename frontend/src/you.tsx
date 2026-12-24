// Who is using the dashboard: their profile, their key, and what each role may do.
import { useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { FileInput } from "@astryxdesign/core/FileInput";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useToast } from "@astryxdesign/core/Toast";
import { VStack } from "@astryxdesign/core/VStack";
import { Bot, Check, CircleAlert, CircleCheck, Eye, Minus } from "lucide-react";
import { mayAlert } from "./alerts.ts";
import { useMoney } from "./money.ts";
import { both } from "./news.ts";
import { About, Face, Group, Local, RenewAgent, Row, Setting, useAct, useRole, useTreasury } from "./parts.tsx";
import { pack } from "./photo.ts";
import { Team } from "./team.tsx";
import { change, SITES, useSettings, username, website, type Settings } from "./settings.ts";
import {
  downloadBackup, hasApproved, hasPassword, inWallets, onItsWay, removeKey, restoreBackup, setFrozen, units, walletWords, amount,
} from "./treasury.ts";

// ---------- profile ----------

export function Profile() {
  const { state, account, mine, locked } = useTreasury();
  const settings = useSettings();
  const { name, bio, site, github, x } = settings;
  const { owner } = state.status;
  return (
    <VStack gap={5}>
      <section className="group person">
        <KeyPattern hash={owner} />
        <Face size={96} />
        <VStack gap={1} hAlign="start">
          <Heading level={2}>{name || "Your profile"}</Heading>
          <Role />
          {bio && <Text as="p" display="block">{bio}</Text>}
          <About>
            {mine ? "You can withdraw, change the rules and freeze transfers."
              : locked ? "Unlock your key to move money or change anything."
              : account.role === "viewer" ? "You can look at this treasury, but not change it."
              : "The owner key is not in this browser. What you choose here waits for a yes in the signer app."}{" "}
            <Link href="#access" hasUnderline>See every role</Link>
          </About>
          {(site || github || x) && (
            <HStack gap={4} wrap="wrap">
              {site && <Link href={site} isExternalLink hasUnderline>{new URL(site).host}</Link>}
              {(["github", "x"] as const).map((site) => settings[site] && (
                <Link key={site} href={SITES[site].url + encodeURIComponent(settings[site])} isExternalLink hasUnderline>
                  {settings[site]} on {SITES[site].label}
                </Link>
              ))}
            </HStack>
          )}
        </VStack>
        <Photo />
      </section>
      <Glance />
      <Checkup />
      <Details key={JSON.stringify([name, bio, site, github, x])} settings={settings} />
      {mine ? <><Backup /><RemoveKey /></> : <><Restore />{locked && <RemoveKey />}</>}
    </VStack>
  );
}

/** One bar per letter of the key's hash, slanted like the logo. The same key always gives the same picture. */
function KeyPattern({ hash }: { hash: string }) {
  const bars = [...hash].map((letter) => parseInt(letter, 16));
  return (
    <figure className="pattern">
      <svg viewBox={`0 0 ${bars.length + 0.2} 16`} preserveAspectRatio="none" role="img" aria-label={`Picture of the owner key ${print(hash)}`}>
        {bars.map((size, i) => <path key={i} d={`M${i} 16 l0.6 ${-size - 1} h0.6 l-0.6 ${size + 1} z`} opacity={0.35 + bars[bars.length - 1 - i] / 25} />)}
      </svg>
      <figcaption>
        <Text type="supporting" color="secondary">
          Drawn from the owner key, {print(hash)}. When it looks different one day, the treasury has another owner.
        </Text>
      </figcaption>
    </figure>
  );
}

/** The treasury in four figures. */
function Glance() {
  const { state } = useTreasury();
  const money = useMoney(state.balance);
  const { usage } = state.status, held = inWallets(state), first = money?.list[0]?.at;
  const all = units(state.balance) + onItsWay(state) + (held ?? 0n) + units(state.purse?.balance);
  const wallets = state.wallets.filter((w) => w.approved).length, payees = state.purse?.payees.length;
  const some = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  return (
    <section className="group glance" aria-label="Your treasury at a glance">
      <Figure label={held === null ? "Yours, without the wallets that can't be read" : "Yours in total"} value={`${amount(all)} USDC`}><Local value={all} /></Figure>
      <Figure label="First money" value={first ? new Date(first).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" }) : "None yet"}>
        {first && <About>{some(money!.list.length, "payment")} since then</About>}
      </Figure>
      <Figure label="Refills by your agent" value={Number(usage.transfers).toLocaleString("en")}>
        <About>{amount(units(usage.exposure) + units(usage.returned))} USDC in all</About>
      </Figure>
      <Figure label="You approved" value={some(wallets, "wallet")}>{payees !== undefined && <About>and {some(payees, "payee")} for the purse</About>}</Figure>
    </section>
  );
}
const Figure = ({ label, value, children }: { label: string; value: string; children: ReactNode }) => (
  <VStack gap={0.5}>
    <Text type="supporting" color="secondary">{label}</Text>
    <Text type="large" weight="semibold" hasTabularNumbers>{value}</Text>
    {children}
  </VStack>
);

type Check = [isDone: boolean, label: string, note: string, action?: ReactNode];
/** What a careful owner has done, and what is left to do. */
function Checkup() {
  const { state, mine, locked } = useTreasury();
  const { backup, alerts } = useSettings();
  const hasKey = mine || locked, isSaved = backup?.key === state.status.owner, old = state.oldWallets?.length ?? 0;
  const checks: Check[] = [
    ...(hasKey ? [
      [isSaved, "Key backup", isSaved
        ? `This browser last saw the file on ${new Date(backup!.at).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" })}. Make sure you still have it, away from this computer.`
        : "This browser has not seen a backup file yet. Without one, losing this browser means losing the money.",
      mine && <Button label="Download key backup" size="sm" onClick={() => downloadBackup()} />],
      [hasPassword(), "Password for your key", hasPassword() ? "Someone who uses this browser still needs your password to move money."
        : "Anyone who can use this browser can move your money.", <Button label="Open Settings" size="sm" href="#settings" />],
    ] as Check[] : [
      [true, "No key in this browser", "Nothing you do here moves money until the owner signs it."],
    ] as Check[]),
    [alerts && mayAlert(), "Alerts", alerts && mayAlert() ? "You hear about it when money leaves a wallet or refills stop, while this page is open in a tab."
      : "Without them you only notice trouble when you look here.", <Button label="Open Settings" size="sm" href="#settings" />],
    [!old, "Approved wallets", old ? `The agent could still send to ${old === 1 ? "a wallet" : `${old} wallets`} you no longer use.`
      : "The agent can't send to any wallet that you stopped using.", <Button label="Open Rules" size="sm" href="#rules" />],
  ];
  const done = checks.filter(([isDone]) => isDone).length;
  return (
    <Group title="Safety check" about={<About>{done === checks.length ? "Everything here is done." : `${done} of ${checks.length} done.`}</About>}>
      {checks.map(([isDone, label, note, action]) => (
        <div key={label} className="row member check">
          <span className={isDone ? "yes" : "todo"}><Icon icon={isDone ? CircleCheck : CircleAlert} /><span className="unseen">{isDone ? "Done" : "To do"}</span></span>
          <VStack gap={0.5}>
            <Text weight="medium">{label}</Text>
            <Text type="supporting" color="secondary">{note}</Text>
          </VStack>
          {!isDone && action && <div className="end">{action}</div>}
        </div>
      ))}
    </Group>
  );
}

function Role() {
  const { mine, locked } = useTreasury();
  return <Badge variant={mine ? "success" : locked ? "info" : "neutral"} label={useRole()} />;
}

function Photo() {
  const { photo } = useSettings();
  const { busy, act, trouble } = useAct(async () => {});
  return (
    <VStack gap={2} className="photo">
      <FileInput
        label="Profile photo"
        description="JPG, PNG or WebP, up to 10 MB."
        accept="image/png,image/jpeg,image/webp"
        value={null}
        isLoading={busy}
        width="100%"
        onChange={(file) => file instanceof File && void act(async () => change({ photo: await pack(file) }), "Photo saved.")}
      />
      {photo && <Button label="Remove photo" size="sm" variant="ghost" onClick={() => change({ photo: "" })} />}
      {trouble}
    </VStack>
  );
}

function Details({ settings }: { settings: Settings }) {
  const toast = useToast();
  const { name, bio, site, github, x } = settings;
  const [draft, setDraft] = useState({ name, bio, site, github, x });
  const [wrong, setWrong] = useState<{ site?: string; github?: string; x?: string }>({});
  const isSame = (["name", "bio", "site", "github", "x"] as const).every((field) => draft[field].trim() === settings[field]);

  function save(event: FormEvent) {
    event.preventDefault();
    const next = { ...draft, name: draft.name.trim().slice(0, 40), bio: draft.bio.trim().slice(0, 160) }, problems: typeof wrong = {};
    for (const field of ["site", "github", "x"] as const)
      try {
        next[field] = field === "site" ? website(draft.site) : username(field, draft[field]);
      } catch (error) {
        problems[field] = (error as Error).message;
      }
    setWrong(problems);
    if (Object.keys(problems).length) return;
    change(next);
    toast({ body: "Profile saved." });
  }
  const link = (site: "github" | "x") => (
    <TextInput
      label={`${SITES[site].label} username`}
      isOptional
      value={draft[site]}
      onChange={(text) => setDraft({ ...draft, [site]: text })}
      status={wrong[site] ? { type: "error", message: wrong[site] } : undefined}
      autoComplete="off"
      autoCapitalize="none"
      hasSpellCheck={false}
      width="100%"
    />
  );
  return (
    <Setting title="About you" about={<About>The app shows this only to you. It is saved in this browser and not sent anywhere.</About>}>
      <form className="form" onSubmit={save} noValidate>
        <TextInput label="Display name" value={draft.name} onChange={(name) => setDraft({ ...draft, name })} autoComplete="nickname" width="100%" />
        <TextArea
          label="A line about you"
          isOptional
          value={draft.bio}
          onChange={(bio) => setDraft({ ...draft, bio: bio.slice(0, 160) })}
          rows={2}
          width="100%"
        />
        <TextInput
          label="Website"
          isOptional
          value={draft.site}
          onChange={(site) => setDraft({ ...draft, site })}
          status={wrong.site ? { type: "error", message: wrong.site } : undefined}
          autoComplete="url"
          autoCapitalize="none"
          hasSpellCheck={false}
          width="100%"
        />
        {link("github")}
        {link("x")}
        <Button label="Save profile" type="submit" isDisabled={isSame} />
      </form>
    </Setting>
  );
}

const Backup = () => (
  <Setting title="Key backup" about={
    <About>
      Your owner key is stored in this browser only, so clearing this site's data deletes it. Whoever holds the backup
      file controls the money, and nobody can recover it for you.
    </About>
  }>
    <Badge variant="success" label="The key is in this browser" />
    <Button label="Download key backup" onClick={() => downloadBackup()} />
  </Setting>
);

function Restore() {
  const { state, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  return (
    <Setting title="Use a key backup" about={<About>Choose the backup file of this treasury to control it from this browser. This also clears a password you set here.</About>}>
      <FileInput
        label="Backup file"
        description="It is named treasury-owner-key.json."
        accept="application/json"
        value={null}
        isLoading={busy}
        width="100%"
        onChange={(file) => file instanceof File && void act(() => restoreBackup(file, state), "Key loaded. This browser can sign now.")}
      />
      {trouble}
    </Setting>
  );
}

/** Without the file the money would be stuck for good, so the owner has to show it first. */
function RemoveKey() {
  const { state, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const [isOpen, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const close = () => {
    setOpen(false);
    setFile(null);
  };
  return (
    <Setting title="Remove the key" about={
      <About>
        For a shared computer. This browser can still watch the treasury, and your backup file brings the key back.
      </About>
    }>
      <Button label="Remove key from this browser" onClick={() => setOpen(true)} />
      <Dialog isOpen={isOpen} onOpenChange={close} width={520}>
        <Layout
          height="auto"
          header={<DialogHeader title="Remove the key from this browser?" hasDivider={false} />}
          content={
            <LayoutContent>
              <VStack gap={4}>
                <Text as="p" display="block">
                  Choose your backup file first. It shows that you still have the key, because nobody can get your money
                  out without it.
                </Text>
                <FileInput
                  label="Backup file"
                  description="It is named treasury-owner-key.json."
                  accept="application/json"
                  value={file}
                  width="100%"
                  onChange={(chosen) => setFile(chosen instanceof File ? chosen : null)}
                />
                {trouble}
              </VStack>
            </LayoutContent>
          }
          footer={
            <LayoutFooter hasDivider={false}>
              <HStack gap={2} justify="end" wrap="wrap">
                <Button label="Cancel" onClick={close} />
                <Button
                  label="Remove key"
                  variant="primary"
                  isDisabled={!file}
                  isLoading={busy}
                  onClick={() => file && void act(() => removeKey(file, state), "Key removed from this browser.")}
                />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>
    </Setting>
  );
}

// ---------- access ----------

const ASKS = "Can ask the owner";
const RIGHTS: [what: string, owner: ReactNode, agent: ReactNode, admin: ReactNode, viewer: ReactNode][] = [
  ["See balances and transfers", true, true, true, true],
  ["Send refills to approved wallets", false, "Inside your limits", false, false],
  ["Pay for web services from the purse", "Can ask the agent", "Payees you approved, inside limits", "Can ask the agent", false],
  ["Withdraw USDC", true, false, ASKS, false],
  ["Change limits", true, false, ASKS, false],
  ["Approve a wallet", true, false, ASKS, false],
  ["Freeze transfers", true, "When someone else uses its key", ASKS, false],
  ["Unfreeze transfers", true, false, ASKS, false],
  ["Change the agent's key", true, false, ASKS, false],
  ["Record spending", true, false, ASKS, false],
];
const Right = ({ of }: { of: ReactNode }) => typeof of === "string" ? <Text>{of}</Text> : (
  <span className={of ? "yes" : "no"}><Icon icon={of ? Check : Minus} /><span className="unseen">{of ? "Yes" : "No"}</span></span>
);
/** Enough of a key's hash to compare two of them. */
const print = (hash: string) => (hash.slice(0, 16).match(/.{4}/g) ?? []).join(" ");

export function Access() {
  const { state, account, canAct, mine, locked, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const { name } = useSettings();
  const { frozen, owner, agent } = state.status;
  // Without a team everyone who signs in shares one account.
  const roles = ["Owner", "Agent", "Admin", ...(account.team ? ["Viewer"] : [])];
  const isYou = mine || locked;
  return (
    <VStack gap={5}>
      <Group title="Who has access" about={<About>The contract on Stellar checks the owner and the agent, so nobody can skip them, not even this app.</About>}>
        <div className="row member">
          <Face size={40} />
          <VStack gap={0.5}>
            <Text weight="semibold">{isYou ? `${name || "You"}, in this browser` : "The owner"}</Text>
            <Text type="supporting" color="secondary">Holds the owner key. Key {print(owner)}</Text>
          </VStack>
          <div className="end"><Badge variant={mine ? "success" : locked ? "info" : "neutral"} label={locked ? "Owner, locked" : "Owner"} /></div>
        </div>
        <div className="row member">
          <span className="bubble"><Icon icon={Bot} /></span>
          <VStack gap={0.5}>
            <Text weight="semibold">Your agent</Text>
            <Text type="supporting" color="secondary">
              {frozen ? "Turned off. It sends nothing." : hasApproved(state)
                ? `Sends refills to ${both(state.wallets.filter((w) => w.approved).map((w) => `your ${w.name} wallet`))}, inside your limits.`
                : `Waits until you approve ${state.wallets.length === 1 ? `your ${walletWords(state)}` : "a wallet"}.`} Key {print(agent)}
            </Text>
          </VStack>
          <div className="end">
            <Switch
              label="Agent may send refills"
              isLabelHidden
              value={!frozen}
              isLoading={busy}
              isDisabled={!canAct}
              disabledMessage={account.role === "viewer" ? "Only an admin can change this." : "Unlock your key first."}
              onChange={(on) => void act(() => setFrozen(state, !on), on ? "Agent turned on." : "Agent turned off.")}
            />
          </div>
        </div>
        {trouble && <div className="row">{trouble}</div>}
        <Row label="Agent's key" note="Change it when someone else may have it. The old key stops working." end={<RenewAgent />} />
        <div className="row member">
          <span className="bubble"><Icon icon={Eye} /></span>
          <VStack gap={0.5}>
            <Text weight="semibold">{isYou ? "Anyone else who signs in" : "You, and anyone else who signs in"}</Text>
            <Text type="supporting" color="secondary">Has a password but no key. What {account.team ? "an admin chooses" : "they choose"} here only happens if the owner signs it.</Text>
          </VStack>
          <div className="end"><Badge variant="neutral" label={account.team ? "No key" : "Admin"} /></div>
        </div>
      </Group>
      {account.team && account.role === "admin" && <Team />}
      <Group title="What each role can do">
        <div className="scroll" tabIndex={0} role="region" aria-label="What each role can do">
          <table className="rights">
            <thead><tr><th scope="col">Action</th>{roles.map((role) => <th key={role} scope="col">{role}</th>)}</tr></thead>
            <tbody>
              {RIGHTS.map(([what, ...rights]) => (
                <tr key={what}><th scope="row">{what}</th>{roles.map((role, i) => <td key={role}><Right of={rights[i]} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </Group>
      <About>A treasury has one owner. To give someone else control you would have to share the key, and then both of you can take all of the money.</About>
    </VStack>
  );
}
