import * as THREE from "three";

export function drawn(width: number, height: number, draw: (g: CanvasRenderingContext2D) => void) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  draw(canvas.getContext("2d")!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** One plate of money. */
export const honeycomb = () =>
  drawn(128, 128, (g) => {
    g.fillStyle = "#b9b9b9";
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = "#fff";
    g.lineWidth = 2.5;
    const r = 10;
    for (let row = 0; row < 10; row++)
      for (let col = 0; col < 9; col++) {
        const x = (col + (row % 2) / 2) * r * Math.sqrt(3), y = row * r * 1.5;
        g.beginPath();
        for (let i = 0; i < 6; i++) g.lineTo(x + r * Math.sin((i * Math.PI) / 3), y + r * Math.cos((i * Math.PI) / 3));
        g.closePath();
        g.stroke();
      }
    g.lineWidth = 6;
    g.strokeRect(0, 0, 128, 128);
  });

/** Repeats without a seam: whatever crosses an edge comes back on the other side. */
const tile = (size: number, draw: (g: CanvasRenderingContext2D) => void) => {
  const stamp = document.createElement("canvas");
  stamp.width = stamp.height = size * 3;
  const g = stamp.getContext("2d")!;
  g.translate(size, size);
  draw(g);
  const texture = drawn(size, size, (out) => {
    for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) out.drawImage(stamp, (x - 1) * size, (y - 1) * size);
  });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = 8;
  return texture;
};

/** Used metal, as a grey map: light is dull and high, dark is polished and low. */
export const wear = (kind: "cast" | "brushed") =>
  tile(512, (g) => {
    const mark = (shade: number, alpha: number) => `rgba(${shade}, ${shade}, ${shade}, ${alpha})`;
    const any = (n: number) => Math.random() * n;
    g.fillStyle = mark(150, 1);
    g.fillRect(0, 0, 512, 512);
    // Smudges
    for (let i = 0; i < 60; i++) {
      const x = any(512), y = any(512), r = 20 + any(90), shade = any(1) < 0.5 ? 60 : 235;
      const spot = g.createRadialGradient(x, y, 0, x, y, r);
      spot.addColorStop(0, mark(shade, 0.16));
      spot.addColorStop(1, mark(shade, 0));
      g.fillStyle = spot;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    if (kind === "cast")
      for (let i = 0; i < 9000; i++) {
        g.fillStyle = mark(any(1) < 0.5 ? 70 : 230, 0.14);
        const size = 1 + any(2.5);
        g.fillRect(any(512), any(512), size, size);
      }
    else
      for (let i = 0; i < 1500; i++) {
        g.fillStyle = mark(any(1) < 0.5 ? 70 : 230, 0.1);
        g.fillRect(any(512), any(512), 60 + any(260), 1);
      }
    // Scratches
    g.lineWidth = 1;
    for (let i = 0; i < 70; i++) {
      const x = any(512), y = any(512), turn = any(6.3), length = 15 + any(90);
      g.strokeStyle = mark(any(1) < 0.7 ? 40 : 250, 0.1 + any(0.25));
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(turn) * length, y + Math.sin(turn) * length);
      g.stroke();
    }
  });

/** One ingot of money: the cells glow, the metal between them does not. */
export const ingot = () =>
  drawn(128, 128, (g) => {
    g.fillStyle = "#2a2a2a";
    g.fillRect(0, 0, 128, 128);
    const r = 15;
    for (let row = 0; row < 6; row++)
      for (let col = 0; col < 6; col++) {
        const x = (col + (row % 2) / 2) * r * Math.sqrt(3), y = row * r * 1.5 + 6;
        const cell = g.createRadialGradient(x, y, 0, x, y, r);
        cell.addColorStop(0, "#ffffff");
        cell.addColorStop(1, "#8a8a8a");
        g.fillStyle = cell;
        g.beginPath();
        for (let i = 0; i < 6; i++) g.lineTo(x + (r - 2) * Math.sin((i * Math.PI) / 3), y + (r - 2) * Math.cos((i * Math.PI) / 3));
        g.fill();
      }
    g.strokeStyle = "#1c1c1c";
    g.lineWidth = 12;
    g.strokeRect(0, 0, 128, 128);
  });

/** White in the middle, black at the edge. */
export const fade = () =>
  drawn(256, 256, (g) => {
    const gradient = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    gradient.addColorStop(0, "#fff");
    gradient.addColorStop(0.45, "#666");
    gradient.addColorStop(1, "#000");
    g.fillStyle = gradient;
    g.fillRect(0, 0, 256, 256);
  });

/** Slow smoke. */
export const cloud = () =>
  drawn(256, 256, (g) => {
    g.fillStyle = "#000";
    g.fillRect(0, 0, 256, 256);
    g.globalCompositeOperation = "lighter";
    for (let i = 0; i < 90; i++) {
      const turn = Math.random() * 6.3, out = Math.random() ** 0.7 * 78, r = 14 + Math.random() * 42;
      const x = 128 + Math.cos(turn) * out, y = 128 + Math.sin(turn) * out;
      const puff = g.createRadialGradient(x, y, 0, x, y, r);
      puff.addColorStop(0, `rgba(255, 255, 255, ${0.03 + Math.random() * 0.06})`);
      puff.addColorStop(1, "rgba(255, 255, 255, 0)");
      g.fillStyle = puff;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  });

/** The maker's plate on the housing. */
export const plate = () =>
  drawn(512, 160, (g) => {
    g.fillStyle = "#8d8781";
    g.fillRect(0, 0, 512, 160);
    g.strokeStyle = g.fillStyle = "#171313";
    g.lineWidth = 6;
    g.strokeRect(14, 14, 484, 132);
    g.textAlign = "center";
    g.font = '800 68px "Plus Jakarta Sans Variable", sans-serif';
    g.fillText("TYCHE", 256, 86);
    g.font = '700 27px "Plus Jakarta Sans Variable", sans-serif';
    g.fillText("ML-DSA-65  /  STELLAR", 256, 126);
  });

/** The dial on the valve: how much is in the wallets, 0 to 100. */
export const dial = () =>
  drawn(256, 256, (g) => {
    g.fillStyle = "#efe7df";
    g.fillRect(0, 0, 256, 256);
    g.translate(128, 128);
    g.fillStyle = g.strokeStyle = "#1a1514";
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (let i = 0; i <= 20; i++) {
      const a = Math.PI * (0.75 + (i / 20) * 1.5), long = i % 5 === 0;
      g.lineWidth = long ? 7 : 3;
      g.beginPath();
      g.moveTo(Math.cos(a) * 112, Math.sin(a) * 112);
      g.lineTo(Math.cos(a) * (long ? 88 : 98), Math.sin(a) * (long ? 88 : 98));
      g.stroke();
      g.font = '700 26px "Plus Jakarta Sans Variable", sans-serif';
      if (long) g.fillText(String(i * 5), Math.cos(a) * 66, Math.sin(a) * 66);
    }
    g.strokeStyle = "#e0a021";
    g.lineWidth = 9;
    g.beginPath();
    g.arc(0, 0, 118, Math.PI * 1.5, Math.PI * 2.25);
    g.stroke();
    g.font = '700 22px "Plus Jakarta Sans Variable", sans-serif';
    g.fillText("USDC", 0, 72);
  });
