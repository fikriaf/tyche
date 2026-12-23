// The 3D vault, showing what is true of this treasury right now.
import { useLayoutEffect, useRef } from "react";
import { animate } from "animejs";
import type { Machine, State as Pose } from "./machine.ts";
import { isLive, units, type State } from "./treasury.ts";

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
// One canvas for the whole visit: a page takes it when it opens.
const canvas = Object.assign(document.createElement("canvas"), { ariaHidden: "true" });
const pose: Partial<Pose> = {};
let machine: Machine | null = null;
let loading = false;

function load() {
  if (loading) return;
  loading = true;
  // Loaded after the numbers, which matter more.
  import("./machine.ts").then(({ createMachine }) => {
    machine = createMachine(canvas, { calm, card: true });
    if (!machine) throw new Error("no WebGL");
    Object.assign(machine.state, pose);
  }).catch(() => document.documentElement.classList.add("flat"));
}

/** Moves the machine to `next`. Only what changed moves. */
function show(next: Partial<Pose>) {
  const changed = Object.entries(next).filter(([part, value]) => pose[part as keyof Pose] !== value);
  if (!changed.length) return;
  Object.assign(pose, next);
  if (!machine) return;
  if (calm) Object.assign(machine.state, next);
  else animate(machine.state, { ...Object.fromEntries(changed), duration: 1600, ease: "inOutSine" });
}

export function Vault({ state }: { state: State }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    slot.current!.append(canvas);
    load();
  }, []);
  useLayoutEffect(() => {
    const live = isLive(state);
    const moving = state.transfers.some((t) => t.status === "sending" || t.status === "burned");
    const flow = moving ? 0.6 : state.wallets.some((w) => units(w.balance)) ? 1 : 0;
    // Money never flies back: a new transfer starts from the vault.
    if (flow < (pose.flow ?? 0)) {
      pose.flow = 0;
      if (machine) machine.state.flow = 0;
    }
    show({
      flow,
      base: state.wallets.some((w) => w.approved && w.balance !== null) ? 1 : 0,
      cold: live && state.status.frozen ? 1 : 0,
      locked: live ? 1 : 0,
      limits: live ? 1 : 0,
      yaw: -0.3,
      pitch: 0.16,
      distance: 11.5,
    });
  });
  return <div className="vault" ref={slot} />;
}
