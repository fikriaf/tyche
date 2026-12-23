// Signing in to this server. That shows the dashboard and never moves money, which takes the owner key.
import { useRef, useState, type FormEvent } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { About, Group, Row, useAct, useTreasury } from "./parts.tsx";
import { api, hasPassword } from "./treasury.ts";

const SHORTEST = 12;
type Field = "code" | "name" | "password" | "next" | "again";
type Form = { path: string; button: string; done?: string; fields: [name: Field, label: string, autoComplete: string, hint?: string][] };
const FORMS = {
  up: { path: "sign-up", button: "Create account", fields: [
    ["code", "Setup code", "off", "The server printed it when it started. Look in its terminal or log."],
    ["name", "Name", "username"],
    ["next", "Password", "new-password", `At least ${SHORTEST} characters. A few random words work well.`],
    ["again", "Password again", "new-password"],
  ] },
  in: { path: "sign-in", button: "Sign in", fields: [["name", "Name", "username"], ["password", "Password", "current-password"]] },
  join: { path: "join", button: "Save and sign in", fields: [
    ["next", "Password", "new-password", `At least ${SHORTEST} characters. A few random words work well.`],
    ["again", "Password again", "new-password"],
  ] },
  change: { path: "password", button: "Change password", done: "Password changed. Every other browser is signed out.", fields: [
    ["password", "Current password", "current-password"],
    ["next", "New password", "new-password", `At least ${SHORTEST} characters. A few random words work well.`],
    ["again", "New password again", "new-password"],
  ] },
} satisfies Record<string, Form>;

/** In a team the name is an email address. `token` comes from the link that opened the page. */
function useForm(ask: keyof typeof FORMS, refresh: () => Promise<void>, { onDone, isTeam, token }: { onDone?: () => void; isTeam?: boolean; token?: string } = {}) {
  const { path, button, done, fields: all }: Form = FORMS[ask];
  const fields = all.map((field): Form["fields"][number] => (isTeam && field[0] === "name" ? ["name", "Email", "username"] : field));
  const { busy, act, trouble } = useAct(refresh);
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState<Partial<Record<Field, string>>>({});
  const [wrong, setWrong] = useState<Partial<Record<Field, string>>>({});
  const [isRefused, setRefused] = useState(false); // shown at the field instead of below
  const show = (problems: typeof wrong) => {
    setWrong(problems);
    setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems: typeof wrong = {};
    for (const [name, label] of fields) if (!typed[name]?.trim()) problems[name] = `Enter the ${label.toLowerCase()}.`;
    if (typed.next && typed.next.length < SHORTEST) problems.next = `Use at least ${SHORTEST} characters.`;
    else if (typed.next && typed.again !== typed.next) problems.again = "The two passwords are different.";
    show(problems);
    if (Object.keys(problems).length) return;
    const { code, name, password, next } = typed;
    let refused = "";
    const isDone = await act(async () => {
      await api(`account/${path}`, ask === "up" ? { code, name, password: next } : ask === "join" ? { token, password: next } : { name, password, next }).catch((error) => {
        if (error.status === 403 && ask !== "join") refused = ask === "change" ? "This is not your current password." : error.message;
        throw error;
      });
    }, done);
    // The server refuses only what was typed first or last here, so say it there.
    setRefused(Boolean(refused));
    if (refused) show({ [ask === "up" ? "code" : "password"]: refused });
    else if (isDone) onDone?.();
  }
  const inputs = fields.map(([name, label, autoComplete, hint]) => (
    <TextInput
      key={name}
      label={label}
      description={hint}
      type={autoComplete.endsWith("password") ? "password" : "text"}
      htmlName={name === "name" ? "username" : name}
      autoComplete={autoComplete as "off"}
      autoCapitalize="none"
      hasSpellCheck={false}
      value={typed[name] ?? ""}
      onChange={(value) => {
        setTyped({ ...typed, [name]: value });
        setWrong({ ...wrong, [name]: undefined });
      }}
      status={wrong[name] ? { type: "error", message: wrong[name] } : undefined}
      width="100%"
    />
  ));
  return { form, submit, inputs, send: <Button label={button} type="submit" variant="primary" isLoading={busy} />, trouble: isRefused ? null : trouble };
}

/** What someone without a session sees. The first person signs up, and after that there is only signing in. */
export function SignedOut({ isNew, isTeam, isExpired, refresh }: { isNew: boolean; isTeam: boolean; isExpired: boolean; refresh: () => Promise<void> }) {
  const { form, submit, inputs, send, trouble } = useForm(isNew ? "up" : "in", refresh, { isTeam });
  return (
    <Card padding={6} className="door">
      <form className="form" ref={form} onSubmit={submit} noValidate>
        <VStack gap={2}>
          <Heading level={1} id="title" tabIndex={-1}>{isNew ? "Create your account" : "Sign in"}</Heading>
          <About>
            {isNew ? `${isTeam ? "You become the first admin of this server, and can invite others then" : "This server has one account, and it is yours"}. It shows you the dashboard. Moving money still takes your owner key.`
              : isTeam ? "This opens the dashboard. Moving money still takes the owner key."
              : "This opens the dashboard. Moving money still takes your owner key."}
          </About>
        </VStack>
        {isExpired && !isNew && <Banner status="info" title="Your session has ended" description="Sign in again to go on. Your treasury and your agent are not affected." />}
        {inputs}
        {send}
        {trouble}
        {!isNew && <Text type="supporting" color="secondary" display="block">
          Forgot the password? {isTeam ? "An admin can give you a link for a new one." : <>Whoever runs the server can <Link href="/docs#run/password" type="supporting" hasUnderline>reset it</Link>.</>}
        </Text>}
      </form>
    </Card>
  );
}

/** What a link from an admin opens, for a first password or a new one. */
export function Join({ token, onDone }: { token: string; onDone: () => Promise<void> }) {
  const { form, submit, inputs, send, trouble } = useForm("join", onDone, { token });
  return (
    <Card padding={6} className="door">
      <form className="form" ref={form} onSubmit={submit} noValidate>
        <VStack gap={2}>
          <Heading level={1} id="title" tabIndex={-1}>Choose your password</Heading>
          <About>
            An admin gave you access to this treasury's dashboard. Moving money still takes the owner key.{" "}
            <Link href="/docs#questions/data" hasUnderline>What is kept about you</Link>
          </About>
        </VStack>
        {inputs}
        {send}
        {trouble}
        <Text type="supporting" color="secondary" display="block">Did you choose one already? <Link href="/dashboard" type="supporting" hasUnderline>Sign in</Link>.</Text>
      </form>
    </Card>
  );
}

export function SignOut() {
  const { busy, act, trouble } = useAct(async () => {});
  return (
    <>
      {/* Loading the page anew also forgets an owner key that was unlocked with its password. */}
      <Button label="Sign out" size="sm" isLoading={busy} onClick={() => act(() => api("account/sign-out", {}).then(() => location.reload()))} />
      {trouble}
    </>
  );
}

function ChangePassword({ name, onClose }: { name: string; onClose: () => void }) {
  const { refresh } = useTreasury();
  const { form, submit, inputs, send, trouble } = useForm("change", refresh, { onDone: onClose });
  return (
    <Dialog isOpen onOpenChange={onClose} width={480}>
      <form ref={form} onSubmit={submit} noValidate>
        <Layout
          height="auto"
          header={<DialogHeader title="Change your password" hasDivider={false} />}
          content={
            <LayoutContent>
              <VStack gap={4}>
                <Text as="p" display="block">This is the password you sign in with. Every other browser is signed out.</Text>
                {/* Tells a password manager which entry to update. */}
                <input type="text" name="username" autoComplete="username" value={name} readOnly hidden />
                {inputs}
                {trouble}
              </VStack>
            </LayoutContent>
          }
          footer={
            <LayoutFooter hasDivider={false}>
              <HStack gap={2} justify="end" wrap="wrap">
                <Button label="Cancel" onClick={onClose} />
                {send}
              </HStack>
            </LayoutFooter>
          }
        />
      </form>
    </Dialog>
  );
}

export function AccountSettings() {
  const { mine, locked, account: { name, team, role } } = useTreasury();
  const [isOpen, setOpen] = useState(false);
  return (
    <Group title="Account" about={<About>Signing in shows this dashboard. It can't move money: that takes your owner key.</About>}>
      <Row
        label={name ? `Signed in as ${name}${team ? `, ${role}` : ""}` : "Signed in with the owner key"}
        note={(mine || locked) && (hasPassword() ? "Signing out locks your owner key, which stays in this browser."
          : "Your owner key stays in this browser when you sign out. On a shared computer, remove it in Profile.")}
        end={<SignOut />}
      />
      {name && <Row label="Password" note="The one you sign in with, not the one for your key." end={<Button label="Change password" size="sm" onClick={() => setOpen(true)} />} />}
      {isOpen && name && <ChangePassword name={name} onClose={() => setOpen(false)} />}
    </Group>
  );
}
