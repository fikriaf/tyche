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
import { TextInput } from "@astryxdesign/core/TextInput";
import { useToast } from "@astryxdesign/core/Toast";
import { VStack } from "@astryxdesign/core/VStack";
import { Bot, Check, Eye, Minus } from "lucide-react";
import { both } from "./news.ts";
import { About, Face, Group, RenewAgent, Row, Setting, useAct, useTreasury } from "./parts.tsx";
import { pack } from "./photo.ts";
import { change, SITES, useSettings, username, type Settings } from "./settings.ts";
import { downloadBackup, hasApproved, removeKey, restoreBackup, setFrozen, walletWords } from "./treasury.ts";

// ---------- profile ----------

export function Profile() {
  const { mine, locked } = useTreasury();
  const settings = useSettings();
  const { name, github, x } = settings;
  return (
    <VStack gap={5}>
      <section className="group person">
        <Face size={96} />
        <VStack gap={1} hAlign="start">
          <Heading level={2}>{name || "Your profile"}</Heading>
          <Role />
          <About>
            {mine ? "You can withdraw, change the rules and freeze transfers."
              : locked ? "Unlock your key to move money or change anything."
              : "The owner key is not in this browser. What you choose here waits for a yes in the signer app."}{" "}
            <Link href="#access" hasUnderline>See every role</Link>
          </About>
          {(github || x) && (
            <HStack gap={4} wrap="wrap">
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
      <Details key={JSON.stringify([name, github, x])} settings={settings} />
      {mine ? <><Backup /><RemoveKey /></> : <><Restore />{locked && <RemoveKey />}</>}
    </VStack>
  );
}

function Role() {
  const { mine, locked } = useTreasury();
  return <Badge variant={mine ? "success" : locked ? "info" : "neutral"} label={mine ? "Owner" : locked ? "Owner, locked" : "Viewer"} />;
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
  const [draft, setDraft] = useState({ name: settings.name, github: settings.github, x: settings.x });
  const [wrong, setWrong] = useState<{ github?: string; x?: string }>({});
  const isSame = (["name", "github", "x"] as const).every((field) => draft[field].trim() === settings[field]);

  function save(event: FormEvent) {
    event.preventDefault();
    const next = { ...draft, name: draft.name.trim().slice(0, 40) }, problems: typeof wrong = {};
    for (const site of ["github", "x"] as const)
      try {
        next[site] = username(site, draft[site]);
      } catch (error) {
        problems[site] = (error as Error).message;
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
    <Setting title="About you" about={<About>Only you see this. It is saved in this browser and not sent anywhere.</About>}>
      <form className="form" onSubmit={save} noValidate>
        <TextInput label="Display name" value={draft.name} onChange={(name) => setDraft({ ...draft, name })} autoComplete="nickname" width="100%" />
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

const RIGHTS: [what: string, owner: ReactNode, agent: ReactNode, viewer: ReactNode][] = [
  ["See balances and transfers", true, true, true],
  ["Send refills to approved wallets", false, "Inside your limits", false],
  ["Pay for web services from the purse", "Can ask the agent", "Payees you approved, inside limits", "Can ask the agent"],
  ["Withdraw USDC", true, false, false],
  ["Change limits", true, false, false],
  ["Approve a wallet", true, false, false],
  ["Freeze transfers", true, "When someone else uses its key", false],
  ["Unfreeze transfers", true, false, false],
  ["Change the agent's key", true, false, false],
  ["Record spending", true, false, false],
];
const Right = ({ of }: { of: ReactNode }) => typeof of === "string" ? <Text>{of}</Text> : (
  <span className={of ? "yes" : "no"}><Icon icon={of ? Check : Minus} /><span className="unseen">{of ? "Yes" : "No"}</span></span>
);
/** Enough of a key's hash to compare two of them. */
const print = (hash: string) => (hash.slice(0, 16).match(/.{4}/g) ?? []).join(" ");

export function Access() {
  const { state, canAct, mine, locked, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const { name } = useSettings();
  const { frozen, owner, agent } = state.status;
  const isYou = mine || locked;
  return (
    <VStack gap={5}>
      <Group title="Who has access" about={<About>The contract on Stellar checks these roles, so nobody can skip them, not even this app.</About>}>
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
              disabledMessage="Unlock your key first."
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
            <Text type="supporting" color="secondary">Has the account's password but no key. What they choose here only happens if the owner signs it.</Text>
          </VStack>
          <div className="end"><Badge variant="neutral" label="Viewer" /></div>
        </div>
      </Group>
      <Group title="What each role can do">
        <div className="scroll" tabIndex={0} role="region" aria-label="What each role can do">
          <table className="rights">
            <thead><tr><th scope="col">Action</th><th scope="col">Owner</th><th scope="col">Agent</th><th scope="col">Viewer</th></tr></thead>
            <tbody>
              {RIGHTS.map(([what, ...roles]) => (
                <tr key={what}><th scope="row">{what}</th>{roles.map((right, i) => <td key={i}><Right of={right} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </Group>
      <About>A treasury has one owner. To give someone else control you would have to share the key, and then both of you can take all of the money.</About>
    </VStack>
  );
}
