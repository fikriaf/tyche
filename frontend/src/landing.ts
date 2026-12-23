import "./landing.css";
import "./offline.ts";
import { animate, createTimeline, onScroll } from "animejs";
import { createMachine, type Part, type State } from "./machine.ts";

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const narrow = matchMedia("(max-width: 56rem), (max-aspect-ratio: 1)");
const story = document.getElementById("story")!;
const footer = document.querySelector("footer")!;
const machine = createMachine(document.getElementById("machine") as HTMLCanvasElement, {
  calm, cover: footer,
});

if (machine) {
  const { state, intro } = machine;
  state.keys = 0;
  state.logo = 1;

  // Below, chapter n holds still from n * 2 to n * 2 + 1, and the machine gets into place
  // for the next one until n * 2 + 2, while the text scrolls away.
  const chapters = story.children.length;
  const tour = createTimeline({ autoplay: false, defaults: { ease: "inOutSine" } });
  /** Where that is on the page, where one screen of scroll is 1000. A hold is short, so the page stays short. */
  const HOLD = 0.6;
  const at = (step: number) => {
    const chapter = Math.floor(step / 2), part = step - chapter * 2;
    return 1000 * (chapter * (1 + HOLD) + Math.min(part, 1) * HOLD + Math.max(0, part - 1));
  };
  const go = (from: number, to: number, pose: Partial<State>, ease = "inOutSine") =>
    tour.add(state, { ...pose, ease, duration: at(to) - at(from) }, at(from));

  go(0, 1, { yaw: -0.4, distance: 11.8 });
  // The logo's bars are drawn, and the machine is behind them.
  go(1, 1.7, { logo: 0 }, "linear");
  // The old key breaks, and the shutter closes in front of the money.
  go(1, 2, { side: -0.2, yaw: 0.45, pitch: 0.12, distance: 12, cold: 1 });
  go(1.6, 2.1, { oldKey: 1 });
  go(1.75, 2.35, { iris: 1 }, "inOutQuad");
  go(2.1, 3, { broken: 1 });
  // The machine opens up.
  go(3, 3.35, { oldKey: 0 });
  go(3, 4, { side: 0, drop: 0.05, yaw: -1.2, pitch: 0.16, distance: 16.5, cold: 0 });
  go(3.3, 3.7, { iris: 0 }, "outQuad");
  go(3.4, 4.3, { open: 1 }, "linear");
  // The agent sends money to Base.
  go(4.8, 5.8, { open: 0 }, "linear");
  go(5, 6, { side: 0.1, drop: 0, yaw: -0.3, pitch: 0.16, distance: 17, base: 1 });
  go(5.9, 6.9, { flow: 1 });
  // The limits hold.
  go(7, 8, { side: -0.24, yaw: 0.28, pitch: 0.08, distance: 12.5, base: 0 });
  go(7.6, 8.3, { limits: 1 });
  go(8.05, 9.1, { siege: 1 });
  // Facing you: shut, keys in, turn, bolts out, open.
  go(9, 9.9, { side: 0.23, yaw: -0.3, pitch: 0.1, distance: 12.6, iris: 1, locked: 0 });
  go(9.9, 10.25, { keys: 1 }, "inOutQuad");
  go(10.2, 10.5, { turn: 1 }, "inOutQuad");
  go(10.4, 10.7, { locked: 1 }, "linear");
  go(10.6, 10.95, { iris: 0, distance: 11.6, yaw: -0.12 }, "outQuad");
  tour.add({ duration: 1 }, at(chapters * 2 - 1) - 1);

  if (calm) {
    // No flight between chapters: each one shows its finished pose.
    const still = () => {
      const chapter = Math.round(Math.min(chapters - 1, Math.max(0, -story.getBoundingClientRect().top / innerHeight / (1 + HOLD) - 0.1)));
      tour.seek(at(chapter * 2 + 0.95));
    };
    addEventListener("scroll", still, { passive: true });
    addEventListener("resize", still);
    still();
  } else {
    onScroll({ target: story, enter: "top top", leave: "bottom bottom", sync: 0.6 }).link(tour);
    if (scrollY < innerHeight / 2) {
      intro.open = 0.55;
      animate(intro, { open: 0, duration: 1800, ease: "outExpo", delay: 150 });
    }
  }

  // Text fades out on its way up and in on its way from below, so it never runs under the menu.
  const sections = [...story.children] as HTMLElement[];
  const header = document.querySelector("header")!;
  const blend = () => {
    for (const section of sections) {
      const { top, bottom } = section.getBoundingClientRect();
      const leaving = (bottom / innerHeight - 0.72) / 0.25, coming = 1 - (top / innerHeight - 0.1) / 0.5;
      const opacity = String(Math.min(1, Math.max(0, Math.min(leaving, coming))));
      // On wide screens the part names follow the machine instead.
      for (const child of section.children as HTMLCollectionOf<HTMLElement>)
        if (child.id !== "parts" || narrow.matches) child.style.opacity = opacity;
    }
    header.classList.toggle("solid", footer.getBoundingClientRect().top < header.offsetHeight);
  };
  addEventListener("scroll", blend, { passive: true });
  addEventListener("resize", blend);
  blend();

  // Names stand under their parts while the machine is open.
  const list = document.getElementById("parts")!;
  const labels = [...list.querySelectorAll<HTMLElement>("[data-part]")];
  const fit = () => {
    document.documentElement.classList.toggle("placed", !narrow.matches);
    if (narrow.matches) for (const label of labels) label.style.transform = "";
  };
  narrow.addEventListener("change", fit);
  fit();
  machine.onFrame((where) => {
    if (narrow.matches) return;
    const shown = Math.max(0, (state.open - 0.75) * 4);
    list.style.opacity = String(shown);
    if (!shown) return;
    const row = labels[0]!.offsetHeight + 12;
    labels.forEach((label, i) => {
      const { x, y } = where(label.dataset.part as Part);
      const top = innerHeight - 16 - row * (i % 2 ? 2 : 1);
      label.style.transform = `translate(${x}px, ${top}px)`;
      label.style.setProperty("--reach", `${Math.max(0, top - y)}px`);
    });
  });
} else {
  document.documentElement.classList.add("flat");
  document.querySelector("header")!.classList.add("solid");
}
