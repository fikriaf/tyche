// Who shares this server: only admins see this, and only when Supabase Auth keeps the people.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { UserRound } from "lucide-react";
import { About, CopyButton, Group, useAct } from "./parts.tsx";
import { api, type Role } from "./treasury.ts";

interface Person { id: string; email: string; role: Role | null; isPending: boolean; isYou: boolean }
/** A link to hand over, and what it is for. */
interface Handover { email: string; token: string; isNew: boolean }

const ROLES: { value: Role; label: string }[] = [{ value: "viewer", label: "Viewer" }, { value: "admin", label: "Admin" }];

export function Team() {
  const [people, setPeople] = useState<Person[]>();
  const load = useCallback(async () => setPeople((await api<{ people: Person[] }>("team")).people), []);
  const { act, trouble } = useAct(load);
  const [handover, setHandover] = useState<Handover>();
  useEffect(() => void act(async () => {}), []);
  return (
    <Group title="Team" about={
      <About>
        Everyone here signs in with their own password. Admins can ask the owner for changes and invite people. Viewers
        only look. Neither can move money.
      </About>
    }>
      {trouble && <div className="row">{trouble}</div>}
      {people?.map((one) => <Member key={one.id} person={one} refresh={load} onLink={setHandover} />)}
      <Invite refresh={load} onLink={setHandover} />
      {handover && <HandOver {...handover} onClose={() => setHandover(undefined)} />}
    </Group>
  );
}

function Member({ person: { id, email, role, isPending, isYou }, refresh, onLink }: { person: Person; refresh: () => Promise<void>; onLink: (link: Handover) => void }) {
  const { busy, act, trouble } = useAct(refresh);
  const [isLeaving, setLeaving] = useState(false);
  const link = async () => onLink({ email, isNew: isPending, ...(await api<{ token: string }>("team/link", { id })) });
  return (
    <div className="row member teammate">
      <span className="bubble"><Icon icon={UserRound} /></span>
      <VStack gap={0.5}>
        <Text weight="semibold">{email}</Text>
        <Text type="supporting" color="secondary">
          {isYou ? "This is you. Another admin can change your access."
            : !role ? "In Supabase, but without access here. Choose a role to let them in."
            : isPending ? "Has not opened the invitation yet." : role === "admin" ? "Can ask for changes and invite people." : "Can look, and nothing else."}
        </Text>
      </VStack>
      <div className="end">
        {isYou ? <Badge variant="neutral" label="Admin" /> : (
          <HStack gap={2} align="center" wrap="wrap" justify="end">
            <Selector
              label={`Role of ${email}`}
              isLabelHidden
              placeholder="No access"
              options={ROLES}
              value={role ?? undefined}
              isDisabled={busy}
              onChange={(next) => void act(() => api("team/role", { id, role: next }), "Role changed.")}
            />
            <Button label={isPending ? "New invitation link" : "Reset password"} size="sm" isLoading={busy} onClick={() => act(link)} />
            <Button label="Remove" size="sm" isDisabled={busy} onClick={() => setLeaving(true)} />
          </HStack>
        )}
      </div>
      {trouble}
      <Dialog isOpen={isLeaving} onOpenChange={() => setLeaving(false)} width={480}>
        <Layout
          height="auto"
          header={<DialogHeader title={`Remove ${email}?`} hasDivider={false} />}
          content={<LayoutContent><Text as="p" display="block">They are signed out at once, and their account is deleted. Supabase's log may still have their email address. To let them back in you would have to invite them again.</Text></LayoutContent>}
          footer={
            <LayoutFooter hasDivider={false}>
              <HStack gap={2} justify="end" wrap="wrap">
                <Button label="Cancel" onClick={() => setLeaving(false)} />
                <Button label="Remove from the team" variant="primary" isLoading={busy} onClick={() => act(() => api("team/remove", { id }), "Removed from the team.").then(() => setLeaving(false))} />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>
    </div>
  );
}

function Invite({ refresh, onLink }: { refresh: () => Promise<void>; onLink: (link: Handover) => void }) {
  const { busy, act, trouble } = useAct(refresh);
  const [email, setEmail] = useState(""), [role, setRole] = useState<Role>("viewer");
  function send(event: FormEvent) {
    event.preventDefault();
    void act(async () => {
      const { token } = await api<{ token: string }>("team/invite", { email, role });
      setEmail("");
      onLink({ email: email.trim(), token, isNew: true });
    });
  }
  return (
    <form className="row invite" onSubmit={send} noValidate>
      <TextInput label="Invite someone" type="email" placeholder="name@example.com" value={email} onChange={setEmail} autoComplete="off" autoCapitalize="none" hasSpellCheck={false} width="100%" />
      <Selector label="Role" options={ROLES} value={role} onChange={(next) => setRole(next as Role)} />
      <Button label="Create invitation" type="submit" variant="primary" isDisabled={!email.trim()} isLoading={busy} />
      {trouble}
    </form>
  );
}

function HandOver({ email, token, isNew, onClose }: Handover & { onClose: () => void }) {
  const link = `${location.origin}/dashboard#join=${token}`;
  return (
    <Dialog isOpen onOpenChange={onClose} width={520}>
      <Layout
        height="auto"
        header={<DialogHeader title={isNew ? "Send this invitation" : "Send this link"} hasDivider={false} />}
        content={
          <LayoutContent>
            <VStack gap={4}>
              <Text as="p" display="block">
                This server sends no email. Give this link to {email} yourself, in a private message. Whoever opens it first
                chooses the password{isNew ? "" : ", and every browser that is signed in with the old one is signed out"}. It works once.
              </Text>
              <Text as="p" display="block" className="address">{link}</Text>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider={false}>
            <HStack gap={2} justify="end" wrap="wrap">
              <Button label="Close" onClick={onClose} />
              <CopyButton value={link} what="link" />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
