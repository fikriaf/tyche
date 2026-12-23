// The documentation: a guide for users, a portal for developers and the reference.
import "@fontsource-variable/plus-jakarta-sans";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "./theme/tyche.css";
import "./theme/layers.css";
import "./dashboard.css";
import "./docs/docs.css";
import { isValidElement, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "@astryxdesign/core/AppShell";
import { CommandPalette } from "@astryxdesign/core/CommandPalette";
import { Heading } from "@astryxdesign/core/Heading";
import { Kbd } from "@astryxdesign/core/Kbd";
import { LayerProvider } from "@astryxdesign/core/Layer";
import { Outline } from "@astryxdesign/core/Outline";
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { Text } from "@astryxdesign/core/Text";
import type { SearchableItem, SearchSource } from "@astryxdesign/core/Typeahead";
import { VStack } from "@astryxdesign/core/VStack";
import { Theme } from "@astryxdesign/core/theme";
import { ArrowLeft, Search } from "lucide-react";
import { Crash } from "./crash.tsx";
import { developers } from "./docs/developers.tsx";
import { guide } from "./docs/guide.tsx";
import { Language, type Page } from "./docs/pieces.tsx";
import { reference } from "./docs/reference.tsx";
import { tycheTheme } from "./theme/tyche.js";

const PAGES: Record<string, Page> = { ...guide, ...developers, ...reference };
const NAMES = Object.keys(PAGES);

// ---------- search ----------

/** Every word a reader can see in a part, so the search finds text and code too. */
const READ = ["children", "rows", "head", "title", "description", "label", "stops", "name", "text", "path", "value"];
function wordsOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(wordsOf).join(" ");
  if (typeof node !== "object" || !node) return "";
  const from = (isValidElement(node) ? node.props : node) as Record<string, unknown>;
  return READ.map((key) => wordsOf(from[key])).join(" ");
}

type Found = SearchableItem<{ page: string; words: string }>;
const ALL: Found[] = NAMES.flatMap((name) => [
  { id: name, label: PAGES[name].title, auxiliaryData: { page: PAGES[name].group, words: PAGES[name].about.toLowerCase() } },
  ...PAGES[name].parts.map(({ id, title, body }) => ({
    id: `${name}/${id}`, label: title, auxiliaryData: { page: PAGES[name].title, words: wordsOf(body).toLowerCase() },
  })),
]);
const source: SearchSource<Found> = {
  bootstrap: () => ["first", "limits", "developers", "api"].map((name) => ALL.find(({ id }) => id === name)!),
  search(query) {
    const asked = query.toLowerCase().split(/\s+/).filter(Boolean);
    // 0 when every word is in the title, 1 when some are only in the text.
    const rank = ({ label, auxiliaryData }: Found) => {
      const title = label.toLowerCase();
      if (asked.every((word) => title.includes(word))) return 0;
      return asked.every((word) => title.includes(word) || auxiliaryData!.words.includes(word)) ? 1 : 2;
    };
    return ALL.filter((item) => rank(item) < 2).sort((a, b) => rank(a) - rank(b)).slice(0, 12);
  },
};

// ---------- the page ----------

function useHash() {
  const [hash, setHash] = useState(location.hash.slice(1));
  useEffect(() => {
    const look = () => {
      // The link that skips the menu points into this page, so the reader stays on it.
      if (location.hash !== "#astryx-app-shell-main") setHash(location.hash.slice(1));
    };
    addEventListener("hashchange", look);
    return () => removeEventListener("hashchange", look);
  }, []);
  return hash;
}

const Next = ({ name, word }: { name?: string; word: string }) => name ? (
  <a href={`#${name}`}>
    <Text type="supporting" color="secondary" display="block">{word}</Text>
    <Text weight="semibold" display="block">{PAGES[name].title}</Text>
  </a>
) : <span />;

function Docs() {
  const hash = useHash();
  const asked = hash.split("/")[0];
  const name = Object.hasOwn(PAGES, asked) ? asked : NAMES[0];
  const { title, about, parts } = PAGES[name];
  const at = NAMES.indexOf(name);
  const language = useState<"curl" | "JavaScript" | "Python">("curl");
  const [isOpen, setOpen] = useState(false);
  const [isMenuOpen, setMenuOpen] = useState(false); // on a phone

  const isFirst = useRef(true);
  useEffect(() => {
    document.title = `${title} | Tyche documentation`;
    const part = hash.includes("/") && document.getElementById(hash);
    if (part) part.scrollIntoView();
    else if (!isFirst.current) {
      scrollTo(0, 0);
      document.getElementById("title")?.focus({ preventScroll: true });
    }
    isFirst.current = false;
  }, [hash, title]);

  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen(true);
      }
      // Astryx marks no result at first, so Enter would do nothing. Here it takes the best one.
      const box = event.target as Element;
      if (event.key === "Enter" && box.matches("dialog [role=combobox]:not([aria-activedescendant])"))
        box.closest("dialog")!.querySelector<HTMLElement>("[role=option]")?.click();
    };
    addEventListener("keydown", press, true);
    return () => removeEventListener("keydown", press, true);
  }, []);

  const menu = (group: Page["group"]) => (
    <SideNavSection title={group}>
      {NAMES.filter((id) => PAGES[id].group === group).map((id) => (
        <SideNavItem key={id} label={PAGES[id].title} href={`#${id}`} isSelected={id === name} size="sm" />
      ))}
    </SideNavSection>
  );
  return (
    <Language value={language}>
      <AppShell
        height="auto"
        contentPadding={0}
        mobileNav={{ isOpen: isMenuOpen, onOpenChange: setMenuOpen }}
        sideNav={
          <SideNav
            header={<SideNavHeading heading="Tyche" headingHref="/" icon={<img src="/icon.svg" alt="" width="32" height="32" />} />}
            topContent={
              <button type="button" className="search" onClick={() => setOpen(true)}>
                <Search size={18} aria-hidden="true" /> Search <Kbd keys="mod+k" />
              </button>
            }
          >
            <SideNavSection title="Dashboard" isHeaderHidden>
              <SideNavItem label="Back to dashboard" icon={ArrowLeft} href="/dashboard" size="sm" />
            </SideNavSection>
            {menu("Guide")}
            {menu("Developers")}
            {menu("Reference")}
          </SideNav>
        }
      >
        <div className="page docs">
          <article>
            <header>
              <Heading level={1} id="title" tabIndex={-1}>{title}</Heading>
              <Text as="p" display="block" type="large" weight="normal" color="secondary">{about}</Text>
            </header>
            {parts.map(({ id, title, body }) => (
              <section key={`${name}/${id}`} id={`${name}/${id}`}>
                <VStack gap={4}><Heading level={2}>{title}</Heading>{body}</VStack>
              </section>
            ))}
            <nav className="turn" aria-label="Previous and next page">
              <Next name={NAMES[at - 1]} word="Previous" />
              <Next name={NAMES[at + 1]} word="Next" />
            </nav>
          </article>
          <aside>
            <Text type="supporting" weight="semibold" display="block">On this page</Text>
            <Outline key={name} label="On this page" density="compact" items={parts.map(({ id, title }) => ({ id: `${name}/${id}`, label: title, level: 1 }))} />
          </aside>
        </div>
      </AppShell>
      <CommandPalette
        label="Search the documentation"
        isOpen={isOpen}
        onOpenChange={setOpen}
        searchSource={source}
        emptySearchText="Nothing found. Try another word."
        onValueChange={(id) => {
          location.hash = id;
          setMenuOpen(false);
        }}
        renderItem={({ label, auxiliaryData }) => (
          <span className="found">
            <Text display="block">{label}</Text>
            <Text type="supporting" color="secondary" display="block">{auxiliaryData!.page}</Text>
          </span>
        )}
      />
    </Language>
  );
}

createRoot(document.getElementById("root")!).render(
  <Theme theme={tycheTheme} mode="dark"><LayerProvider><Crash><Docs /></Crash></LayerProvider></Theme>,
);
