import "@fontsource-variable/plus-jakarta-sans";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "./theme/tyche.css";
import "./theme/layers.css";
import "./dashboard.css";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { LayerProvider } from "@astryxdesign/core/Layer";
import { Link } from "@astryxdesign/core/Link";
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Text } from "@astryxdesign/core/Text";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { VStack } from "@astryxdesign/core/VStack";
import { Theme } from "@astryxdesign/core/theme";
import { ArrowLeftRight, KeyRound, LayoutDashboard, SlidersHorizontal } from "lucide-react";
import { blockedBy, Overview } from "./overview.tsx";
import { Funds, OwnerKey, Rules, Setup } from "./pages.tsx";
import { CopyButton, Treasury, useAct, useSettled, useTreasury } from "./parts.tsx";
import { tycheTheme } from "./theme/tyche.js";
import { api, holdsKey, isLive, setFrozen, spent, units, type Live, type State } from "./treasury.ts";

const PAGES = {
  overview: { title: "Overview", icon: LayoutDashboard },
  funds: { title: "Move funds", icon: ArrowLeftRight },
  rules: { title: "Rules", icon: SlidersHorizontal },
  key: { title: "Owner key", icon: KeyRound },
};
type Name = keyof typeof PAGES;

// The address names the page: #funds/withdraw is the withdraw tab of Move funds.
let route = "overview";
const readRoute = () => {
  const [name] = location.hash.slice(1).split("/");
  // Anything else is a link inside the page, such as the skip link.
  if (!name) route = "overview";
  else if (name in PAGES) route = location.hash.slice(1);
  return route;
};
const onRoute = (changed: () => void) => {
  addEventListener("hashchange", changed);
  return () => removeEventListener("hashchange", changed);
};

/** The newest state from the server, asked for every two seconds. */
function useServer() {
  const [state, setState] = useState<State>();
  const [failure, setFailure] = useState("");
  const asked = useRef(0), shown = useRef(0);
  const refresh = useCallback(async () => {
    const turn = ++asked.current;
    try {
      const next = await api<State>("state");
      if (turn < shown.current) return; // a newer answer is already on screen
      shown.current = turn;
      setState(next);
      setFailure("");
    } catch (error) {
      setFailure((error as Error).message);
    }
  }, []);
  useEffect(() => {
    let timer = 0, open = true;
    (async function poll() {
      await refresh();
      if (open) timer = window.setTimeout(poll, 2_000);
    })();
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [refresh]);
  return { state, failure, refresh };
}

function App() {
  const { state, failure, refresh } = useServer();
  const here = useSyncExternalStore(onRoute, readRoute);
  const [name, tab = ""] = here.split("/") as [Name, string?];
  const live = state && isLive(state);
  const gone = useSettled(live ? spent(state) : 0n);
  const title = live ? PAGES[name].title : "Dashboard";
  useEffect(() => void (document.title = `${title} | Tyche Treasury`), [title]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    scrollTo(0, 0);
    document.getElementById("title")?.focus({ preventScroll: true });
  }, [name, live]);

  const banner = failure && (
    <Banner
      status="error"
      container={live ? "card" : "section"}
      title="Can't reach the treasury server"
      description={state ? "Trying again every 2 seconds. The numbers below may be old." : "Trying again every 2 seconds."}
    />
  );
  if (!live)
    return (
      <AppShell height="auto" banner={banner} contentPadding={0} topNav={<TopNav heading={<TopNavHeading heading="Tyche" headingHref="/" logo={<Logo />} />} />}>
        <div className="page">{state ? <Setup state={state} refresh={refresh} /> : !failure && <Loading />}</div>
      </AppShell>
    );
  return (
    <Treasury value={{ state, mine: holdsKey(state), gone, refresh }}>
      <AppShell height="auto" contentPadding={0} sideNav={<Menu here={name} state={state} />}>
        <div className="page">
          <Header title={title} offline={banner} />
          {name === "funds" ? <Funds tab={tab} /> : name === "rules" ? <Rules /> : name === "key" ? <OwnerKey /> : <Overview />}
        </div>
      </AppShell>
    </Treasury>
  );
}

const Logo = () => <img src="/icon.svg" alt="" width="32" height="32" />;

const Menu = ({ here, state }: { here: Name; state: Live }) => (
  <SideNav
    header={<SideNavHeading heading="Tyche" headingHref="/" icon={<Logo />} />}
    footer={
      <section className="account" aria-label="Your treasury">
        <div>
          <Text type="supporting" color="secondary" display="block">Treasury address</Text>
          <Text>{state.treasury.slice(0, 6)}…{state.treasury.slice(-6)}</Text>
        </div>
        <CopyButton value={state.treasury} isIcon />
        <HStack gap={2} justify="between" wrap="wrap" className="network">
          <Text type="supporting" color="secondary">{state.network === "local" ? "Local network, test money" : "Stellar testnet"}</Text>
          {state.network === "testnet" && (
            <Link type="supporting" href={`https://stellar.expert/explorer/testnet/contract/${state.treasury}`} isExternalLink hasUnderline>Explorer</Link>
          )}
        </HStack>
      </section>
    }
  >
    <SideNavSection title="Dashboard" isHeaderHidden>
      {Object.entries(PAGES).map(([name, { title, icon }]) => (
        <SideNavItem key={name} label={title} icon={icon} href={`#${name}`} isSelected={here === name} size="lg" />
      ))}
    </SideNavSection>
  </SideNav>
);

function Header({ title, offline }: { title: string; offline: ReactNode }) {
  const { state, mine, refresh } = useTreasury();
  const { busy, act, trouble } = useAct(refresh);
  const { frozen } = state.status;
  const [words, look] = offline ? (["Not connected", "error"] as const)
    : frozen ? (["Frozen", "info"] as const)
    : !state.approved ? (["Needs approval", "warning"] as const)
    : !units(state.balance) ? (["Needs USDC", "warning"] as const)
    : blockedBy(state) ? (["Refills stopped", "warning"] as const)
    : (["Active", "success"] as const);
  return (
    <VStack gap={3} className="header">
      <HStack gap={3} align="center" wrap="wrap">
        <Heading level={1} id="title" tabIndex={-1}>{title}</Heading>
        <Badge variant={look} label={words} />
        {/* Before the first approval there is nothing to freeze. */}
        {mine && state.approved && !frozen && (
          <Button
            className="freeze"
            label="Freeze transfers"
            tooltip="Stops every agent transfer until you unfreeze."
            isLoading={busy}
            onClick={() => act(() => setFrozen(state, true), "Transfers frozen.")}
          />
        )}
      </HStack>
      {offline}
      {frozen && (
        <Banner
          status="info"
          title="Transfers are frozen"
          description="The agent sends nothing until you unfreeze. You can still withdraw."
          endContent={mine && (
            <Button
              label="Unfreeze transfers"
              size="sm"
              isLoading={busy}
              onClick={() => act(() => setFrozen(state, false), "Transfers unfrozen.")}
            />
          )}
        />
      )}
      {trouble}
      {!mine && (
        <Banner
          status="info"
          title="You can watch this treasury but not control it"
          description="This browser does not hold the owner key."
          endContent={title !== PAGES.key.title && <Button label="Use a key backup" href="#key" size="sm" />}
        />
      )}
    </VStack>
  );
}

const Loading = () => (
  <div role="status" aria-label="Loading the treasury">
    <VStack gap={5}>
      <Skeleton width={220} height={36} />
      <Skeleton height={220} index={1} />
      <Skeleton height={160} index={2} />
    </VStack>
  </div>
);

createRoot(document.getElementById("root")!).render(
  <Theme theme={tycheTheme} mode="dark">
    <LayerProvider>
      <App />
    </LayerProvider>
  </Theme>,
);
