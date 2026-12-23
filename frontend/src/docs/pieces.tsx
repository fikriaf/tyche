// What the documentation pages are made of.
import { createContext, use, useState, type ReactNode } from "react";
import { Button } from "@astryxdesign/core/Button";
import { tokenize } from "@astryxdesign/core/CodeBlock";
import { HStack } from "@astryxdesign/core/HStack";
import { Link } from "@astryxdesign/core/Link";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import { VStack } from "@astryxdesign/core/VStack";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Copy, type LucideIcon } from "lucide-react";

export const REPO = "https://github.com/rade-nugroho/tyche";
/** The server this page came from, so every example works as it is. */
export const HERE = location.origin;

/** One page: an opening, then parts that the contents list and the search can link to. */
export interface Page {
  group: "Guide" | "Developers" | "Reference";
  title: string;
  /** One sentence under the title. */
  about: string;
  parts: Part[];
}
export interface Part {
  id: string;
  title: string;
  body: ReactNode;
}

export const P = ({ children }: { children: ReactNode }) => <Text as="p" display="block">{children}</Text>;
export const C = ({ children }: { children: ReactNode }) => <code>{children}</code>;
/** A link to another page here, or out to the web. */
export const A = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} hasUnderline isExternalLink={href.startsWith("https:")}>{children}</Link>
);

// ---------- code ----------

type Lang = "bash" | "json" | "python" | "rust" | "ts" | "plaintext";

/** Astryx's own code block adds a style element, which the server's security policy blocks. This one uses only its reader. */
function Painted({ code, lang }: { code: string; lang: Lang }) {
  const tokens = tokenize(code, lang);
  return code.split("\n").map((line, i, lines) => {
    let at = 0;
    const parts: ReactNode[] = [];
    for (const { type, start, end } of tokens[i] ?? []) {
      parts.push(line.slice(at, start), <span key={start} className={`is-${type}`}>{line.slice(start, end)}</span>);
      at = end;
    }
    return <span key={i}>{parts}{line.slice(at)}{i < lines.length - 1 && "\n"}</span>;
  });
}

function useCopy(text: string) {
  const toast = useToast();
  return async () => {
    try {
      await navigator.clipboard.writeText(text); // missing on a plain http address
      toast({ body: "Copied." });
    } catch {
      toast({ type: "error", body: "The browser did not allow copying. Select the text instead." });
    }
  };
}

export function Code({ children, label, lang = "plaintext", top }: { children: string; label?: string; lang?: Lang; top?: ReactNode }) {
  const copy = useCopy(children);
  return (
    <figure className="code">
      <figcaption>
        {top ?? <Text type="supporting" color="secondary">{label}</Text>}
        <Button label="Copy" size="sm" variant="ghost" onClick={copy} />
      </figcaption>
      <pre tabIndex={0} aria-label={label ?? "Code"}><code><Painted code={children} lang={lang} /></code></pre>
    </figure>
  );
}

const LANGS = { curl: "plaintext", JavaScript: "ts", Python: "python" } as const;
type Choice = keyof typeof LANGS;
/** One choice of language for every example on the page. */
export const Language = createContext<[Choice, (next: Choice) => void]>(["curl", () => {}]);

/** The same thing in the language of your choice. */
function Example({ code }: { code: Record<Choice, string> }) {
  const [choice, choose] = use(Language);
  return (
    <Code lang={LANGS[choice]} label={`Request with ${choice}`} top={
      <SegmentedControl label="Language" size="sm" value={choice} onChange={(next) => choose(next as Choice)}>
        {Object.keys(LANGS).map((name) => <SegmentedControlItem key={name} value={name} label={name} />)}
      </SegmentedControl>
    }>
      {code[choice]}
    </Code>
  );
}

/** How to read an address of the API, after `SignIn`. */
export function Request({ path }: { path: string }) {
  const url = HERE + path;
  return <Example code={{
    curl: `curl -b cookies.txt ${url}`,
    JavaScript: `const answer = await fetch("${url}", { headers: { cookie } });\nconsole.log(await answer.json());`,
    Python: `import json, urllib.request\n\nask = urllib.request.Request("${url}", headers={"cookie": cookie})\nwith urllib.request.urlopen(ask) as answer:\n    print(json.load(answer))`,
  }} />;
}

/** How to get the cookie that `Request` sends. */
export function SignIn() {
  const url = `${HERE}/api/account/sign-in`;
  return <Example code={{
    curl: `# sign-in.json holds {"name": "…", "password": "…"}\ncurl -c cookies.txt -H "content-type: application/json" -d @sign-in.json ${url}`,
    JavaScript: `const { TYCHE_NAME: name, TYCHE_PASSWORD: password } = process.env;
const reply = await fetch("${url}", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name, password }),
});
const cookie = reply.headers.getSetCookie()[0].split(";")[0];`,
    Python: `import json, os, urllib.request

me = {"name": os.environ["TYCHE_NAME"], "password": os.environ["TYCHE_PASSWORD"]}
ask = urllib.request.Request("${url}", json.dumps(me).encode(), {"content-type": "application/json"})
with urllib.request.urlopen(ask) as reply:
    cookie = reply.headers["set-cookie"].split(";")[0]`,
  }} />;
}

/** Sends the request for real and shows what this server says. Only for reading. */
export function Try({ path }: { path: string }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ note: string; text?: string }>();
  async function send() {
    setBusy(true);
    const start = performance.now();
    try {
      const res = await fetch(path);
      const text = JSON.stringify(await res.json(), null, 2);
      const time = `Status ${res.status}, ${Math.round(performance.now() - start)} ms`;
      setAnswer({ note: res.status === 401 ? `${time}. Sign in on the dashboard, then send it again.` : time, text });
    } catch {
      setAnswer({ note: "This server did not answer. Is it running?" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <VStack gap={3}>
      <HStack gap={3} align="center" wrap="wrap">
        <Button label={answer ? "Send again" : "Send request"} isLoading={busy} onClick={send} />
        <span role="status"><Text color="secondary" hasTabularNumbers>{answer?.note ?? "Asks this server and shows the real answer."}</Text></span>
      </HStack>
      {answer?.text && <div className="live"><Code label="The real answer" lang="json">{answer.text}</Code></div>}
    </VStack>
  );
}

// ---------- lists ----------

/** An address to copy. */
export const Place = ({ value }: { value: string }) => (
  <span className="place">
    <C>{value}</C>
    <IconButton label={`Copy ${value}`} tooltip="Copy" icon={<Icon icon={Copy} />} variant="ghost" size="sm" onClick={useCopy(value)} />
  </span>
);

export const Facts = ({ head, rows }: { head: string[]; rows: ReactNode[][] }) => (
  <div className="scroll" tabIndex={0} role="region" aria-label={head.join(", ")}>
    <table className="facts">
      <thead><tr>{head.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
      <tbody>
        {rows.map(([name, ...cells], i) => (
          <tr key={i}><th scope="row">{name}</th>{cells.map((cell, n) => <td key={n} data-head={head[n + 1]}>{cell}</td>)}</tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Names, their types and what they hold. */
export const Fields = ({ title, rows }: { title?: string; rows: [name: string, type: string, about: ReactNode][] }) => (
  <VStack gap={2}>
    {title && <Text as="p" display="block" weight="semibold">{title}</Text>}
    <dl className="fields">
      {rows.map(([name, type, about]) => (
        <div key={name}>
          <dt><code>{name}</code> <Text type="supporting" color="secondary">{type}</Text></dt>
          <dd><Text>{about}</Text></dd>
        </div>
      ))}
    </dl>
  </VStack>
);

export const Endpoint = ({ method, path }: { method: "GET" | "POST"; path: string }) => (
  <p className="endpoint"><strong className={method === "GET" ? "reads" : "changes"}>{method}</strong> <code>{path}</code></p>
);

export interface Stop {
  icon: LucideIcon;
  name: string;
  text: ReactNode;
  /** Red while the treasury protects the money, gold once it is on another chain. */
  side: "safe" | "out";
}
/** The way money or a message takes, in order. */
export const Way = ({ label, stops }: { label: string; stops: Stop[] }) => (
  <ol className="way" aria-label={label}>
    {stops.map(({ icon: Icon, name, text, side }) => (
      <li key={name} className={side}>
        <span className="stop"><Icon size={20} aria-hidden="true" /></span>
        <strong>{name}</strong>
        <Text type="supporting" color="secondary" display="block">{text}</Text>
      </li>
    ))}
  </ol>
);
