// The password that protects the owner key in this browser.
import { use, useEffect, useState, type FormEvent } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack } from "@astryxdesign/core/HStack";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { Treasury, useAct } from "./parts.tsx";
import { downloadBackup, hasPassword, lock, removePassword, setPassword, unlock } from "./treasury.ts";

const SHORTEST = 10;
const IDLE = 15 * 60_000;

/** Forgets the open key when nobody has touched the page for a while. */
export function useAutoLock(refresh: () => Promise<void>) {
  useEffect(() => {
    // Compares clock times, because timers stand still while the computer sleeps.
    let touched = Date.now();
    const check = () => {
      if (Date.now() - touched < IDLE) return;
      touched = Date.now();
      if (!hasPassword()) return;
      lock();
      void refresh();
    };
    const touch = () => {
      check(); // The first click after a long sleep must find the key locked.
      touched = Date.now();
    };
    const timer = setInterval(check, 10_000);
    addEventListener("pointerdown", touch, true);
    addEventListener("keydown", touch, true);
    return () => {
      clearInterval(timer);
      removeEventListener("pointerdown", touch, true);
      removeEventListener("keydown", touch, true);
    };
  }, [refresh]);
}

type Ask = "set" | "open" | "remove";
const WORDS: Record<Ask, [title: string, button: string, done: string]> = {
  set: ["Set a password", "Set password", "Password set."],
  open: ["Unlock your key", "Unlock", "Key unlocked."],
  remove: ["Remove the password?", "Remove password", "Password removed."],
};

function PasswordDialog({ ask, onClose, refresh }: { ask: Ask; onClose: () => void; refresh: () => Promise<void> }) {
  const { busy, act, trouble } = useAct(refresh);
  const [password, setTyped] = useState("");
  const [again, setAgain] = useState("");
  const [saved, setSaved] = useState(false);
  const [wrong, setWrong] = useState<{ password?: string; again?: string; saved?: string }>({});
  const [title, button, done] = WORDS[ask];
  const hasTreasury = use(Treasury) !== null;
  const error = (message?: string) => (message ? { type: "error" as const, message } : undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems = ask !== "set" ? { password: password ? undefined : "Enter your password." } : {
      password: password.length < SHORTEST ? `Use at least ${SHORTEST} characters.` : undefined,
      again: again !== password ? "The two passwords are different." : undefined,
      saved: saved ? undefined : "Save the backup file first. It is the only way back if you forget the password.",
    };
    setWrong(problems);
    if (Object.values(problems).some(Boolean)) return;
    if (await act(() => (ask === "set" ? setPassword : ask === "open" ? unlock : removePassword)(password), done)) onClose();
  }
  return (
    <Dialog isOpen onOpenChange={onClose} width={480}>
      <form onSubmit={submit} noValidate>
        <Layout
          height="auto"
          header={<DialogHeader title={title} hasDivider={false} />}
          content={
            <LayoutContent>
              <VStack gap={4}>
                <Text as="p" display="block">
                  {ask === "set" ? "After this, moving money takes two things: this browser and your password. You enter it each time you open the dashboard, and after 15 minutes without a click."
                    : ask === "open" ? "Your key stays open until you close or reload this page, or leave it for 15 minutes."
                    : "Anyone who can use this browser could then move your money."}
                </Text>
                <TextInput
                  label="Password"
                  type="password"
                  value={password}
                  onChange={setTyped}
                  autoComplete={ask === "set" ? "new-password" : "current-password"}
                  status={error(wrong.password)}
                  width="100%"
                />
                {ask === "set" && (
                  <>
                    <TextInput label="Password again" type="password" value={again} onChange={setAgain} autoComplete="new-password" status={error(wrong.again)} width="100%" />
                    <VStack gap={2} hAlign="start">
                      <Text as="p" display="block">Nobody can reset this password. If you forget it, only your backup file brings the key back.</Text>
                      <Button label="Download key backup" size="sm" onClick={() => downloadBackup()} />
                      <CheckboxInput
                        label="I have the backup file in a safe place"
                        value={saved}
                        onChange={setSaved}
                        status={wrong.saved ? { type: "error", message: wrong.saved } : undefined}
                      />
                    </VStack>
                  </>
                )}
                {ask === "open" && (
                  <Text type="supporting">Forgot it? {hasTreasury
                    ? <Link href="#profile" hasUnderline onClick={onClose}>Use your backup file</Link>
                    : "There is no treasury here yet, so you can clear this site's data in the browser and start with a new key. Only its backup file can bring the old one back."}</Text>
                )}
                {trouble}
              </VStack>
            </LayoutContent>
          }
          footer={
            <LayoutFooter hasDivider={false}>
              <HStack gap={2} justify="end" wrap="wrap">
                <Button label="Cancel" onClick={onClose} />
                <Button label={button} type="submit" variant="primary" isLoading={busy} />
              </HStack>
            </LayoutFooter>
          }
        />
      </form>
    </Dialog>
  );
}

/** A button that opens the matching question. */
export function PasswordButton({ ask, refresh, isPrimary }: { ask: Ask; refresh: () => Promise<void>; isPrimary?: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const label = { set: "Set a password", open: "Unlock", remove: "Remove password" }[ask];
  return (
    <>
      <Button label={label} size="sm" variant={isPrimary ? "primary" : "secondary"} onClick={() => setOpen(true)} />
      {isOpen && <PasswordDialog ask={ask} refresh={refresh} onClose={() => setOpen(false)} />}
    </>
  );
}

export const Unlock = ({ refresh }: { refresh: () => Promise<void> }) => (
  <Banner
    status="info"
    title="Your key is locked"
    description="Enter your password to move money or change anything."
    endContent={<PasswordButton ask="open" refresh={refresh} isPrimary />}
  />
);
