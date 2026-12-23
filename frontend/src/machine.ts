// The vault machine. Every part stands for a part of the product; `state` holds
// the whole pose, so the pages only animate numbers.
// The machine's axis is z, and its front faces +z.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { FXAAPass } from "three/addons/postprocessing/FXAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { mergeGeometries, toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { magma, rough } from "./magma.ts";
import { cloud, dial, fade, ingot, plate, wear } from "./textures.ts";

const TAU = Math.PI * 2;
const { clamp, lerp, smoothstep } = THREE.MathUtils;
const rand = (low: number, high: number) => low + Math.random() * (high - low);

export const PARTS = ["owner", "agent", "crown", "lock", "core", "valve"] as const;
export type Part = (typeof PARTS)[number];

const START = {
  /** Where the machine sits on wide screens, as shares of the width and height. Then distance and angles. */
  side: 0.22, drop: 0, distance: 12.5, yaw: -0.62, pitch: 0.2,
  /** 0 assembled, 1 taken apart. */
  open: 0,
  /** 0 warm, 1 dark and cold. */
  cold: 0,
  /** The old kind of key: on screen, then broken. */
  oldKey: 0, broken: 0,
  /** Money on its way to a wallet. */
  base: 0, flow: 0,
  /** Limit rings, then the attacks they stop. */
  limits: 0, siege: 0,
  /** 0 bolts in, 1 locked. */
  locked: 1, turn: 0,
  /** 0 keys drawn out, 1 in their locks. */
  keys: 1,
  /** 1 shows the logo instead of the machine. On the way to 0 its bars are drawn like bolts and the machine comes forward. */
  logo: 0,
  /** The shutter in front of the money: 0 open, 1 shut. */
  iris: 0,
};
export type State = typeof START;

// ---------- shapes ----------

type Shapes = THREE.BufferGeometry[];
const BEVEL = 0.025;
/** The crown is this far from its middle to its face. */
const FACE = 0.25 + BEVEL;

const around = (count: number, make: (angle: number, i: number) => Shapes) =>
  Array.from({ length: count }, (_, i) => make((i / count) * TAU, i)).flat();
const at = (g: THREE.BufferGeometry, angle: number, radius: number, z = 0) =>
  g.translate(radius, 0, z).rotateZ(angle);
const box = (x: number, y: number, z: number) => new RoundedBoxGeometry(x, y, z, 1, Math.min(x, y, z) * 0.18);
/** A cylinder along y with cut edges, which is what catches the light. */
const turned = (radius: number, length: number, sides = 32, cut = Math.min(radius, length) * 0.16) =>
  new THREE.LatheGeometry([
    [0, -length / 2], [radius - cut, -length / 2], [radius, cut - length / 2],
    [radius, length / 2 - cut], [radius - cut, length / 2], [0, length / 2],
  ].map(([x, y]) => new THREE.Vector2(x, y)), sides);
/** The same along the machine's axis. */
const rod = (radius: number, length: number, sides = 24) => turned(radius, length, sides).rotateX(Math.PI / 2);
const extrude = (shape: THREE.Shape, depth: number, curveSegments = 72) =>
  new THREE.ExtrudeGeometry(shape, {
    depth, curveSegments, bevelEnabled: true, bevelSize: BEVEL, bevelThickness: BEVEL, bevelOffset: -BEVEL, bevelSegments: 1,
  }).translate(0, 0, -depth / 2);

/** A disc with teeth and a hole, `depth` thick, centred on z = 0. */
function gear(teeth: number, root: number, tip: number, hole: number, depth: number, duty = 0.5, cuts: THREE.Path[] = []) {
  const shape = new THREE.Shape();
  const arc = (radius: number, from: number, to: number) => {
    const steps = Math.max(1, Math.ceil((to - from) / 0.07));
    for (let i = 0; i <= steps; i++) {
      const a = lerp(from, to, i / steps);
      shape[shape.curves.length || i ? "lineTo" : "moveTo"](Math.cos(a) * radius, Math.sin(a) * radius);
    }
  };
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * TAU, pitch = TAU / teeth;
    arc(tip, a, a + pitch * duty);
    arc(root, a + pitch * duty, a + pitch);
  }
  if (hole) shape.holes.push(new THREE.Path().absarc(0, 0, hole, 0, TAU, true));
  shape.holes.push(...cuts);
  return extrude(shape, depth);
}
const ring = (outer: number, hole: number, depth: number) => {
  const shape = new THREE.Shape().absarc(0, 0, outer, 0, TAU);
  shape.holes.push(new THREE.Path().absarc(0, 0, hole, 0, TAU, true));
  return extrude(shape, depth, 96);
};

/** An arrow loop: the cross-shaped slit archers shot through. */
function arrowLoop(angle: number, radius: number) {
  const long = 0.13, wide = 0.026, arm = 0.075;
  const cross = [
    [-long, -wide], [-wide, -wide], [-wide, -arm], [wide, -arm], [wide, -wide], [long, -wide],
    [long, wide], [wide, wide], [wide, arm], [-wide, arm], [-wide, wide], [-long, wide],
  ];
  return new THREE.Path(cross.map(([x, y]) => new THREE.Vector2(radius + x!, y!).rotateAround(new THREE.Vector2(), angle)));
}

/** Lays the metal's grain over a shape at one scale, from whichever side each face looks. */
function wrap(g: THREE.BufferGeometry) {
  const { position, normal, uv } = g.attributes as Record<string, THREE.BufferAttribute>;
  for (let i = 0; i < position!.count; i += 3) {
    const side = [0, 1, 2].map((axis) =>
      Math.abs(normal!.getComponent(i, axis) + normal!.getComponent(i + 1, axis) + normal!.getComponent(i + 2, axis)));
    const facing = side.indexOf(Math.max(...side));
    for (let k = i; k < i + 3; k++)
      uv!.setXY(k, position!.getComponent(k, facing === 0 ? 1 : 0) * 0.45, position!.getComponent(k, facing === 2 ? 1 : 2) * 0.45);
  }
  return g;
}

/** One mesh, however many pieces it is made of. */
function solid(pieces: Shapes, material: THREE.Material) {
  const mesh = new THREE.Mesh(
    mergeGeometries(pieces.map((g) => wrap(toCreasedNormals(g.index ? g.toNonIndexed() : g, 0.62)))), material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

const polygon = (sides: number, radius: number) => Array.from({ length: sides }, (_, i) =>
  new THREE.Vector2(Math.cos((i / sides) * TAU), Math.sin((i / sides) * TAU)).multiplyScalar(radius));

/** Points into the machine. `sides` shapes the handle, so the two keys never look alike. Each keyhole has its key's shape. */
const key = (size: number, sides: number, teeth: number[]) => {
  const outline = (radius: number) => polygon(sides, radius);
  const bow = new THREE.Shape(outline(0.38));
  bow.holes.push(new THREE.Path().absarc(0, 0, 0.2, 0, TAU, true));
  const collar = new THREE.Shape(outline(0.31));
  collar.holes.push(new THREE.Path().absarc(0, 0, 0.23, 0, TAU, true));
  const upright = (g: THREE.BufferGeometry) => g.rotateY(Math.PI / 2).translate(0, 0, 0.78);
  return [
    upright(extrude(bow, 0.08, 32)), upright(extrude(collar, 0.14, 32)),
    rod(0.07, 1.1).translate(0, 0, -0.1), rod(0.125, 0.09).translate(0, 0, 0.36), rod(0.1, 0.05).translate(0, 0, 0.27),
    rod(0.09, 0.05).translate(0, 0, 0.2),
    ...teeth.map((height, i) => box(0.05, height, 0.07).translate(0, -height / 2 - 0.05, -0.6 + i * 0.11)),
  ].map((g) => g.scale(size, size, size));
};

/** Three.js lets a copy's or a corner's colour change the surface but not its light. This does both. */
const tintLight: THREE.Material["onBeforeCompile"] = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor.rgb;");
};

/** Swings a little past the end and comes back, like something with weight. */
const settle = (t: number) => 1 - (1 - t) ** 2.2 * Math.cos(t * Math.PI * 1.35);

// ---------- light ----------

/** A photo studio around the machine. Metal is only as good as what it reflects. */
function studio() {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0x0b0a0b);
  const panel = (width: number, height: number, x: number, y: number, z: number, power: number, tint = 0xffffff) => {
    const lamp = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power), side: THREE.DoubleSide }),
    );
    lamp.position.set(x, y, z);
    lamp.lookAt(0, 0, 0);
    room.add(lamp);
  };
  panel(9, 4, 0, 9, 3, 7, 0xfff3e8); // big soft box overhead
  panel(1.6, 10, -9, 1, 5, 9, 0xdfeaff); // tall strip on the left
  panel(0.9, 9, 8, 2, 6, 9, 0xfff3e8); // thin strip on the right
  panel(7, 5, 6, 1, -9, 2.4, 0xff6a3c); // ember behind
  panel(12, 3, 0, -8, 5, 0.7, 0xffd9c4); // a little from the floor
  return room;
}

/** Light that leaves the core in shafts and is cut by whatever stands in its way. */
const RAYS = {
  uniforms: { tDiffuse: { value: null }, from: { value: new THREE.Vector2() }, power: { value: 0 } },
  vertexShader: "varying vec2 at; void main(){ at = uv; gl_Position = vec4(position.xy, 0., 1.); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 from; uniform float power; varying vec2 at;
    void main(){
      vec2 hop = (at - from) * .62 / 14.;
      float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
      vec2 p = at - hop * jitter;
      vec3 shaft = vec3(0.);
      float weight = 1.;
      for (int i = 0; i < 14; i++) {
        p -= hop;
        shaft += min(max(texture2D(tDiffuse, p).rgb - 1.1, 0.), .6) * weight;
        weight *= .915;
      }
      gl_FragColor = texture2D(tDiffuse, at) + vec4(shaft / 14. * power, 0.);
    }`,
};

/** Hides the steps a dark gradient gets on 8-bit screens. */
const GRAIN = {
  uniforms: { tDiffuse: { value: null }, time: { value: 0 } },
  vertexShader: "varying vec2 at; void main(){ at = uv; gl_Position = vec4(position.xy, 0., 1.); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform float time; varying vec2 at;
    void main(){
      float noise = fract(sin(dot(gl_FragCoord.xy + time, vec2(12.9898, 78.233))) * 43758.5453) - .5;
      gl_FragColor = texture2D(tDiffuse, at) + noise * .014;
    }`,
};

// ---------- scene ----------

export interface Machine {
  state: State;
  /** Shown once on load, on top of the scroll. 1 is taken apart. */
  intro: { open: number };
  /** Called after each frame with where a part is on screen, in CSS pixels. */
  onFrame(listener: (where: (part: Part) => { x: number; y: number }) => void): void;
}

/** Returns null when the browser has no WebGL; the page reads the same without it. */
export function createMachine(
  canvas: HTMLCanvasElement,
  /** `cover` hides the canvas once it reaches the top. `card` keeps the machine in the middle of a small canvas. */
  options: { calm: boolean; cover?: Element; card?: boolean },
): Machine | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, powerPreference: "high-performance" });
  } catch {
    canvas.remove();
    return null;
  }
  const touch = matchMedia("(pointer: coarse)").matches;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false; // depth of field draws the scene twice
  const state = { ...START };
  const intro = { open: 0 };

  const scene = new THREE.Scene();
  // Tone mapping turns this into --ground (#141213) from base.css.
  const ground = new THREE.Color(0.01972, 0.01778, 0.01873);
  scene.background = ground;
  const room = new THREE.PMREMGenerator(renderer);
  scene.environment = room.fromScene(studio(), 0.02).texture;
  room.dispose();
  const camera = new THREE.PerspectiveCamera(35, 1, 1, 60);

  const sun = new THREE.DirectionalLight(0xfff0e2, 2.4);
  sun.position.set(-6, 8, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536, 1536);
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -6.5, right: 6.5, top: 6, bottom: -6, near: 2, far: 26 });
  const rim = new THREE.DirectionalLight(0xa9c4e6, 2.2);
  rim.position.set(7, 4, -8);
  const glow = new THREE.PointLight(0xff4a22, 17, 12, 1.7);
  scene.add(sun, rim);

  const cast = wear("cast"), brushed = wear("brushed");
  const metal = (color: number, roughness: number, grain: THREE.Texture, bump: number, metalness = 0.92) =>
    new THREE.MeshStandardMaterial({ color, metalness, roughness, roughnessMap: grain, bumpMap: grain, bumpScale: bump });
  const iron = metal(0x3a3738, 0.95, cast, 1.6, 0.8); // body
  const forged = metal(0x5a5657, 0.8, cast, 1.1); // crown
  const steel = metal(0xa39d98, 0.5, brushed, 0.5); // rings and trim
  const bronze = metal(0x6d5a50, 0.62, brushed, 0.6); // lock
  const nickel = metal(0xd6d0c8, 0.42, brushed, 0.4); // keys

  // ---------- parts ----------

  const machine = new THREE.Group();
  scene.add(machine);
  const group = (...children: THREE.Object3D[]) => new THREE.Group().add(...children);
  const place = (object: THREE.Object3D, home: [number, number, number], away: [number, number, number]) => {
    machine.add(object);
    return { object, home: new THREE.Vector3(...home), away: new THREE.Vector3(...away) };
  };

  const tooth = TAU / 16;
  const crownPart = group(
    solid([gear(16, 2.5, 2.92, 2, 0.5, 0.56, Array.from({ length: 16 }, (_, i) => arrowLoop((i + 0.28) * tooth, 2.72)))], forged),
    solid([
      ring(2.06, 1.9, 0.74), ring(2.46, 2.36, 0.56),
      ...around(16, (a) => [at(rod(0.05, 0.08, 6), a + tooth * 0.78, 2.32, FACE)]),
      ...around(96, (a, i) => [at(box(i % 8 ? 0.04 : 0.09, 0.012, 0.03), a, 1.98, 0.39)]),
    ], steel),
  );
  // Someone is home: light behind the arrow loops.
  const windows = new THREE.Mesh(
    mergeGeometries(around(16, (a) => [at(new THREE.PlaneGeometry(0.34, 0.22), a + 0.28 * tooth, 2.72)])), new THREE.MeshBasicMaterial());
  windows.position.z = 0.02 - FACE;
  crownPart.add(windows);

  const lockPart = new THREE.Group();
  const wheel = group(
    solid([gear(56, 1.7, 1.82, 1.6, 0.32), ring(1.34, 1.24, 0.36)], bronze),
    // The lattice that ML-DSA is built on.
    solid(around(30, (a) => [1, -1].map((lean) => at(box(0.46, 0.035, 0.07).rotateZ(lean * 0.75), a, 1.47, lean * 0.05))), steel),
  );
  lockPart.add(wheel);
  const bolts = Array.from({ length: 8 }, (_, i) => {
    const piece = solid([
      turned(0.1, 0.5).rotateZ(Math.PI / 2),
      turned(0.14, 0.09, 6).rotateZ(Math.PI / 2).translate(-0.22, 0, 0),
    ], nickel);
    const arm = group(piece);
    arm.rotation.z = (i / 8) * TAU + TAU / 16;
    wheel.add(arm);
    return piece;
  });

  // The shutter: each blade turns on a pin and slides over its neighbour.
  const blade = (() => {
    const middle = 1.28, half = 0.25, span = 2.3;
    const shape = new THREE.Shape().absarc(0, 0, middle + half, 0, span, false).absarc(0, 0, middle - half, span, 0, true);
    return extrude(shape, 0.012, 40).translate(-middle, 0, 0);
  })();
  const blades = Array.from({ length: 11 }, (_, i) => {
    const leaf = solid([blade.clone()], steel);
    leaf.position.x = 1.28;
    leaf.rotation.y = 0.028; // the tilt lets every blade lie on the next one
    const arm = group(leaf);
    arm.rotation.z = (i / 11) * TAU;
    arm.position.z = -0.23;
    wheel.add(arm);
    return leaf;
  });

  // Where the keys go in. They stand still, held by the crown, while the wheel behind them turns.
  const dark = new THREE.MeshBasicMaterial({ color: 0x040303 });
  const keyholes = ([[-1.25, 6, 0.34, 0.265, 0.235, 1], [1.25, 40, 0.26, 0.195, 0.17, 0.68]] as const).map(
    ([x, sides, outer, inner, slot, size]) => {
      const y = -0.8, half = 0.045 * size, round = 0.095 * size, angle = Math.atan2(y, x);
      const body = new THREE.Shape(polygon(sides, outer));
      body.holes.push(new THREE.Path().absarc(0, 0, inner + 0.008, 0, TAU, true));
      const start = Math.asin(half / round) - Math.PI / 2;
      const hole = new THREE.Path().absarc(0, 0, round, start, Math.PI * 1.5 - Math.asin(half / round), false);
      hole.lineTo(-half, -slot).lineTo(half, -slot).closePath();
      const front = new THREE.Shape().absarc(0, 0, inner, 0, TAU);
      front.holes.push(hole);
      const plug = group(solid([extrude(front, 0.34, 32)], steel), new THREE.Mesh(new THREE.CircleGeometry(inner, 32), dark));
      plug.children[1]!.position.z = -0.17;
      const mount = group(solid([extrude(body, 0.34, 40)], bronze), plug);
      mount.position.set(x, y, 0.4);
      lockPart.add(solid([at(box(0.44, 0.2, 0.18), angle, 1.71, 0.36)], bronze), mount);
      return plug;
    });

  const glass = new THREE.Mesh(
    new THREE.CylinderGeometry(1.05, 1.05, 1.3, 64, 1, true).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({
      color: 0x000000, roughness: 0.06, metalness: 0, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, envMapIntensity: 1.4,
    }),
  );
  const corePart = group(
    solid([
      ring(1.22, 1.05, 0.1).translate(0, 0, 0.66), ring(1.22, 1.05, 0.1).translate(0, 0, -0.66),
      ...around(10, (a) => [at(rod(0.03, 1.32, 12), a, 1.135)]),
      ...around(10, (a) => [at(rod(0.05, 0.05, 6), a, 1.135, 0.73)]),
    ], steel),
    glass, glow,
  );

  const housing = group(
    solid([
      ...Array.from({ length: 8 }, (_, i) => gear(36, 1.96, 2.05, 1.55, 0.09, 0.7).translate(0, 0, 0.62 - i * 0.24)),
      ring(1.66, 1.5, 1.9).translate(0, 0, -0.2),
      ...around(8, (a) => [at(box(0.16, 0.36, 1.95), a + TAU / 16, 2.07, -0.2)]),
    ], iron),
    solid(around(8, (a) => [
      at(box(0.05, 0.17, 1.4), a + TAU / 16, 2.16, -0.2),
      ...[0.62, -1.02].map((z) => at(turned(0.06, 0.06, 6).rotateZ(Math.PI / 2), a + TAU / 16, 2.17, z)),
    ]), steel),
  );

  // Two dozen gears in a ring, each driving the next.
  const train = new THREE.InstancedMesh(
    solid([gear(12, 0.2, 0.252, 0.07, 0.05, 0.42), ring(0.13, 0.07, 0.08)], bronze).geometry, bronze, 24);
  train.castShadow = train.receiveShadow = true;
  housing.add(train);
  const cable = (start: number, turn: number, thick: number) =>
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(Array.from({ length: 9 }, (_, i) => {
      const t = i / 8, a = start + turn * t, r = 2.12 + Math.sin(t * Math.PI) * 0.1;
      return new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0.62 - t * 1.75);
    })), 64, thick, 10);
  housing.add(solid([cable(0.95, 0.5, 0.045), cable(1.06, 0.5, 0.045), cable(1.17, 0.5, 0.045), cable(-0.95, -0.7, 0.06)], iron));
  const conduit = new THREE.Mesh(cable(-0.8, -0.7, 0.03), new THREE.MeshBasicMaterial());
  housing.add(conduit);
  const sign = plate();
  const label = new THREE.Mesh(
    new THREE.PlaneGeometry(1.05, 0.33),
    new THREE.MeshStandardMaterial({ map: sign, bumpMap: sign, bumpScale: 2, metalness: 0.7, roughness: 0.45 }),
  );
  // Reads from the side the housing shows when the machine lies open.
  label.position.set(Math.cos(0.72) * 2.14, Math.sin(0.72) * 2.14, -0.2);
  label.rotation.set(0, Math.PI / 2, 0.72, "ZYX");
  label.receiveShadow = true;
  housing.add(label);

  const back = group(
    solid([
      gear(12, 2.1, 2.26, 0, 0.2, 0.34), ring(1.5, 1.2, 0.36).translate(0, 0, -0.1),
      ...around(6, (a) => [at(box(0.8, 0.13, 0.16), a, 1, -0.16)]),
    ], iron),
    solid([
      gear(24, 0.6, 0.7, 0.2, 0.3).translate(0, 0, -0.24), rod(0.2, 0.7).translate(0, 0, -0.3),
      ...around(24, (a) => [at(rod(0.05, 0.08, 6), a, 1.85, -0.13)]),
    ], steel),
  );

  // The way out runs along +x, from the side of the housing.
  const disc = (radius: number, x: number, width: number, sides = 48) =>
    turned(radius, width, sides).rotateZ(Math.PI / 2).translate(x, 0, 0);
  const handle = solid([
    new THREE.TorusGeometry(0.4, 0.05, 14, 48).rotateX(Math.PI / 2),
    ...[0, 1, 2].map((i) => box(0.78, 0.04, 0.07).rotateY((i * Math.PI) / 3)),
    turned(0.1, 0.12, 6),
  ], bronze);
  handle.position.set(2.75, 1.15, 0);
  const valvePart = group(
    solid([
      new THREE.CylinderGeometry(0.42, 0.42, 1.2, 48, 1, true).rotateZ(Math.PI / 2).translate(2.75, 0, 0),
      new THREE.CylinderGeometry(0.34, 0.34, 1.2, 48, 1, true).scale(-1, 1, 1).rotateZ(Math.PI / 2).translate(2.8, 0, 0),
      disc(0.66, 2.2, 0.13), turned(0.27, 0.42).translate(2.75, 0.52, 0),
    ], iron),
    solid([
      new THREE.TorusGeometry(0.5, 0.05, 12, 48).rotateY(Math.PI / 2).translate(2.5, 0, 0),
      new THREE.TorusGeometry(0.5, 0.05, 12, 48).rotateY(Math.PI / 2).translate(3, 0, 0),
      new THREE.TorusGeometry(0.46, 0.13, 18, 56).rotateY(Math.PI / 2).translate(3.38, 0, 0),
      ...around(8, (a) => [disc(0.06, 2.29, 0.08, 6).translate(0, 0.54, 0).rotateX(a)]),
      turned(0.05, 0.6, 16).translate(2.75, 0.95, 0),
    ], steel),
    handle,
  );
  const needle = solid([box(0.17, 0.014, 0.01).translate(0.05, 0, 0), rod(0.024, 0.03, 16)], new THREE.MeshStandardMaterial({ color: 0xc22a10, roughness: 0.5 }));
  const face = new THREE.Mesh(
    new THREE.CircleGeometry(0.2, 40),
    new THREE.MeshStandardMaterial({ map: dial(), roughness: 0.4, emissive: 0xffffff, emissiveMap: dial(), emissiveIntensity: 0.12 }),
  );
  face.position.z = 0.055;
  needle.position.z = 0.075;
  const gauge = group(solid([rod(0.23, 0.1, 48), ring(0.235, 0.19, 0.05).translate(0, 0, 0.06), rod(0.05, 0.3).translate(0, 0, -0.15)], steel), face, needle);
  gauge.position.set(2.75, -0.05, 0.6);
  valvePart.add(gauge);

  const parts = {
    owner: place(solid(key(1, 6, [0.16, 0.1, 0.17, 0.12]), nickel), [-1.25, -0.8, 1.5], [0.35, 0.9, 3.3]),
    agent: place(solid(key(0.68, 28, [0.12, 0.17]), nickel), [1.25, -0.8, 1.545], [-0.5, -0.5, 2.75]),
    crown: place(crownPart, [0, 0, 1.1], [0, 0, 1.75]),
    lock: place(lockPart, [0, 0, 1.05], [0, 0, 0.45]),
    core: place(corePart, [0, 0, 0], [0, 0, -0.7]),
    valve: place(valvePart, [0, 0, -0.2], [0.7, 0, -2.6]),
    housing: place(housing, [0, 0, 0], [0, 0, -2.75]),
    back: place(back, [0, 0, -1.35], [0, 0, -3.5]),
  };
  /** Who leaves first when the machine opens, and how far it turns on the way. */
  const LEAVE: Record<keyof typeof parts, [lag: number, turn: number]> = {
    owner: [0, 0], agent: [0.07, 0], crown: [0.12, 0.39], lock: [0.2, -0.8], valve: [0.26, 0], housing: [0.26, 0], core: [0.34, 0.6], back: [0.42, -0.5],
  };

  // Limits: three arcs of light set into the crown.
  const arcs = [2.1, 2.17, 2.24].map((radius) => {
    const track = new THREE.Mesh(
      new THREE.RingGeometry(radius, radius + 0.035, 160, 1, Math.PI / 2, -TAU),
      new THREE.MeshBasicMaterial({ color: 0x140b09, side: THREE.DoubleSide }),
    );
    const lit = new THREE.Mesh(track.geometry.clone(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    track.position.z = FACE + 0.003;
    lit.position.z = FACE + 0.007;
    crownPart.add(track, lit);
    return lit;
  });

  // ---------- money ----------

  const COUNT = 130, LEAVING = 24;
  const hot = new THREE.MeshStandardMaterial({
    metalness: 0.7, roughness: 0.35, emissive: 0xffffff, emissiveMap: ingot(), emissiveIntensity: 1.25,
  });
  hot.onBeforeCompile = tintLight;
  const money = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), hot, COUNT);
  money.frustumCulled = false;
  machine.add(money);
  const plates = Array.from({ length: COUNT }, (_, i) => ({
    angle: rand(0, TAU), radius: 0.9 * Math.sqrt(rand(0.1, 1)), z: rand(-0.62, 0.62), tilt: rand(-0.5, 0.5),
    width: rand(0.13, 0.26), height: rand(0.15, 0.3), shade: Math.random() ** 2, order: i / LEAVING, orbit: rand(0.28, 0.6),
  }));
  const base = new THREE.Vector3(5.4, 0, -0.2);
  const route = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.6, 0, -0.2), new THREE.Vector3(1.8, 0, -0.2), new THREE.Vector3(3.4, 0, -0.2),
    new THREE.Vector3(4.3, 0.3, 0.2), base,
  ]);
  const frameShape = new THREE.Shape(polygon(6, 0.96));
  frameShape.holes.push(new THREE.Path(polygon(6, 0.86)));
  const goldMetal = metal(0xffb84a, 0.4, brushed, 0.4, 1);
  goldMetal.emissive.set(0xff9a1a);
  goldMetal.emissiveIntensity = 0.25;
  goldMetal.transparent = true;
  const baseFrame = solid([extrude(frameShape, 0.16)], goldMetal);
  baseFrame.position.copy(base);
  machine.add(baseFrame);

  // ---------- the old key ----------

  const oldMetal = metal(0x9fb0bd, 0.6, brushed, 0.6);
  oldMetal.transparent = true;
  const oldKey = new THREE.Group();
  const shards = [
    ...Array.from({ length: 12 }, (_, i) => {
      const shape = new THREE.Shape().absarc(0, 0, 0.62, (i / 12) * TAU, ((i + 1) / 12) * TAU, false);
      shape.absarc(0, 0, 0.4, ((i + 1) / 12) * TAU, (i / 12) * TAU, true);
      return new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: false, curveSegments: 8 }).translate(0, 0.9, -0.08);
    }),
    ...Array.from({ length: 9 }, (_, i) => new THREE.BoxGeometry(0.2, 0.22, 0.16).translate(0, 0.18 - i * 0.22, 0)),
    ...[0.34, 0.24, 0.38].map((w, i) => new THREE.BoxGeometry(w, 0.13, 0.12).translate(0.1 + w / 2, -1.52 + i * 0.24, 0)),
  ].map((geometry) => {
    geometry.computeBoundingBox();
    const middle = geometry.boundingBox!.getCenter(new THREE.Vector3());
    const piece = solid([geometry], oldMetal);
    piece.geometry.translate(-middle.x, -middle.y, -middle.z);
    oldKey.add(piece);
    return {
      piece, middle,
      push: middle.clone().multiplyScalar(rand(0.5, 1.4)).add(new THREE.Vector3(rand(-0.9, 0.9), rand(-0.6, 0.6), rand(-0.4, 1.8))),
      spin: new THREE.Euler(rand(-3, 3), rand(-3, 3), rand(-3, 3)),
    };
  });
  scene.add(oldKey);

  // ---------- the logo ----------

  // The corners of public/icon.svg.
  const lava = magma();
  const logo = new THREE.Group();
  const corner = ([x, y]: number[]) => new THREE.Vector2((x! - 1003) / 330, (1000 - y!) / 330);
  // A card only ever shows the machine.
  const bars = (options.card ? [] : [
    [[509, 250], [826, 250], [613, 1435], [341, 1183]],
    [[875, 550], [1192, 550], [1006, 1585], [825, 1750], [689, 1585]],
    [[1349, 250], [1666, 250], [1498, 1183], [1136, 1435]],
  ]).map((corners) => {
    const bar = new THREE.Mesh(rough(extrude(new THREE.Shape(corners.map(corner)), 0.85), touch ? 0.12 : 0.07), lava.material);
    bar.castShadow = bar.receiveShadow = true;
    logo.add(bar);
    return bar;
  });
  scene.add(logo);

  // ---------- attacks ----------

  const ATTACKS = [[-7, 4.5, 6], [-2.5, 7, 6], [-6, -4, 7]].map((from, i) => {
    const shot = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.13).scale(0.5, 0.5, 2.6),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.9, 2.3), transparent: true }),
    );
    const wave = new THREE.Mesh(
      new THREE.RingGeometry(0.96, 1, 6),
      new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    const start = new THREE.Vector3(...(from as [number, number, number]));
    const angle = Math.atan2(start.y, start.x);
    machine.add(shot, wave);
    return { shot, wave, start, hit: new THREE.Vector3(Math.cos(angle) * 2.7, Math.sin(angle) * 2.7, 1.5), delay: i * 0.27 };
  });

  const SPARKS = 28;
  const sparks = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 0.05, 0.05), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.1, 0.7) }), ATTACKS.length * SPARKS);
  sparks.frustumCulled = false;
  machine.add(sparks);
  const flights = Array.from({ length: sparks.count }, () => ({
    x: rand(-1, 1), y: rand(-0.7, 1.2), z: rand(0.1, 1.6), speed: rand(1.2, 3.4), size: rand(0.05, 0.16),
  }));

  // ---------- the wall ----------

  // Three rings of city wall, battlements inward. The windows give the size away.
  const wall = new THREE.Group();
  const stone = metal(0xffffff, 1, cast, 3, 0);
  stone.envMapIntensity = 0.3;
  stone.vertexColors = true;
  stone.emissive.set(0xffffff);
  stone.onBeforeCompile = tintLight;
  /** The glow of the vault, worked out once per corner: strong on the battlements, gone behind the text. */
  const glowOn = (mesh: THREE.Mesh, radius: number, strength: number) => {
    const { position, normal } = mesh.geometry.attributes as Record<string, THREE.BufferAttribute>;
    const tint = new Float32Array(position!.count * 3);
    for (let i = 0; i < position!.count; i++) {
      const x = position!.getX(i), y = position!.getY(i), away = Math.hypot(x, y);
      const facing = Math.max(0, -(x * normal!.getX(i) + y * normal!.getY(i)) / away);
      const light = strength * Math.exp(-Math.max(0, away - radius) * 1.5) * (0.12 + facing * 0.88);
      tint.set([0.0045 + light, 0.0035 + light * 0.13, 0.0037 + light * 0.05], i * 3);
    }
    mesh.geometry.setAttribute("color", new THREE.BufferAttribute(tint, 3));
    return mesh;
  };
  const rings = ([[6.1, -4.5, 26], [6.8, -8, 30], [7.4, -12, 34]] as const).map(([radius, z, teeth], level) => {
    const outline = new THREE.Shape().absarc(0, 0, radius + 24, 0, TAU); // past the edge of the widest screen
    const inside: THREE.Vector2[] = [];
    const windows: Shapes = [];
    for (let i = 0; i < teeth; i++) {
      const pitch = TAU / teeth, a = i * pitch;
      for (const [turn, reach] of [[0, 0], [0.29, 0], [0.58, 0], [0.58, 0.95], [0.79, 0.95], [1, 0.95]] as const)
        inside.push(new THREE.Vector2(radius + reach, 0).rotateAround(new THREE.Vector2(), a + turn * pitch));
      if ((i * 7 + level * 3) % 9 < 2) windows.push(at(new THREE.BoxGeometry(0.26, 0.05, 0.02), a + 0.29 * pitch, radius + 0.5, 1.06));
    }
    outline.holes.push(new THREE.Path(inside));
    const ringOf = group(
      glowOn(solid([extrude(outline, 2, 64)], stone), radius, [0.13, 0.1, 0.07][level]!),
      new THREE.Mesh(mergeGeometries(windows), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 0.42, 0.13) })),
    );
    ringOf.position.z = z;
    wall.add(ringOf);
    return { ringOf, pace: (level % 2 ? 1 : -1) * (0.01 + level * 0.005) };
  });
  const fog = (scene.fog = new THREE.Fog(ground));
  // A card has no room for a city.
  if (!options.card) scene.add(wall);

  // ---------- air ----------

  const haze = new THREE.Mesh(
    new THREE.PlaneGeometry(26, 26),
    new THREE.MeshBasicMaterial({ map: fade(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  haze.position.z = -7;
  const embers = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 0.75, 0.3) }),
    options.card ? 16 : 30,
  );
  embers.frustumCulled = false;
  const drift = Array.from({ length: embers.count }, () => ({
    x: rand(-9, 9), y: rand(0, 11), z: rand(-6, 6.5), speed: rand(0.08, 0.3), sway: rand(0, TAU), size: rand(0.008, 0.024),
  }));
  const puff = cloud();
  const smoke = [[-3, 1, -3, 11], [3.5, -1.5, -5, 14], [1, 2, 2.6, 8]].map(([x, y, z, size], i) => {
    const sheet = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({ map: puff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
    );
    sheet.position.set(x!, y!, z!);
    sheet.rotation.z = i * 2;
    return sheet;
  });
  haze.material.fog = false;
  const air = new THREE.Group().add(haze, ...(options.card ? [] : smoke));
  scene.add(air, embers);

  // ---------- frame ----------

  // No multisampling: some GPUs (Adreno X1) then draw a broken frame now and then. FXAA smooths the edges instead.
  const composer = new EffectComposer(renderer);
  const lens = new BokehPass(scene, camera, { focus: 10, aperture: 0.002, maxblur: 0.008 });
  // Smoke has no surface to focus on.
  const blur = lens.render.bind(lens);
  lens.render = (...pass) => {
    air.visible = false;
    blur(...pass);
    air.visible = true;
  };
  const rays = new ShaderPass(RAYS);
  const grain = new ShaderPass(GRAIN);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(lens);
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.34, 0.5, 1.25));
  composer.addPass(rays);
  composer.addPass(new OutputPass());
  composer.addPass(new FXAAPass());
  composer.addPass(grain);

  let width = 1, height = 1;
  /** 0 is everything, 1 drops the lens blur and light shafts, 2 also shadows and extra pixels. */
  let savings = touch ? 1 : 0;
  const fitCanvas = () => {
    lens.enabled = rays.enabled = savings < 1;
    sun.castShadow = savings < 2;
    renderer.setPixelRatio(Math.min(devicePixelRatio, [1.5, 1.5, 1][savings]!));
    renderer.setSize(width, height, false);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(width, height);
    camera.aspect = width / height;
  };
  new ResizeObserver(() => {
    width = canvas.clientWidth || 1;
    height = canvas.clientHeight || 1;
    fitCanvas();
  }).observe(canvas);

  const listeners: Parameters<Machine["onFrame"]>[0][] = [];
  const point = new THREE.Vector3(), orbit = new THREE.Vector3(), pose = new THREE.Object3D(), color = new THREE.Color();
  const deep = new THREE.Color("#b3200a"), bright = new THREE.Color("#ff5a1f"), ice = new THREE.Color("#3d5d78");
  const gold = new THREE.Color("#ff9d1c"), struck = new THREE.Color("#ff4a22");
  const where = (part: Part) => {
    parts[part].object.getWorldPosition(point);
    if (part === "valve") machine.localToWorld(point.copy(parts.valve.object.position).add(orbit.set(2.75, 0, 0)));
    point.project(camera);
    return { x: ((point.x + 1) / 2) * width, y: ((1 - point.y) / 2) * height };
  };

  // The machine leans towards the pointer and its gears feel the scroll.
  const lean = { x: 0, y: 0, toX: 0, toY: 0 };
  if (!options.calm && matchMedia("(pointer: fine)").matches)
    addEventListener("pointermove", (event) => {
      lean.toX = event.clientX / innerWidth - 0.5;
      lean.toY = event.clientY / innerHeight - 0.5;
    }, { passive: true });
  let gears = 0, rush = 0, scrolled = scrollY;

  let time = 0, last = performance.now(), late = 0;
  renderer.setAnimationLoop((now) => {
    const took = (now - last) / 1000, step = Math.min(0.05, took);
    last = now;
    // Nothing to draw when the canvas is hidden or the rest of the page, which is opaque, covers it.
    if (width < 2 || (options.cover && options.cover.getBoundingClientRect().top <= 0)) return;
    if (!options.calm) time += step;
    // Two seconds under 28 frames a second: give up some looks for smoothness. Gaps come from hidden tabs.
    late = took > 0.5 ? 0 : took > 1 / 28 ? late + 1 : Math.max(0, late - 1);
    if (late > 56 && savings < 2) {
      savings++;
      late = 0;
      fitCanvas();
    }
    const s = state, open = Math.max(s.open, intro.open);

    lean.x += (lean.toX - lean.x) * (1 - Math.exp(-step * 3));
    lean.y += (lean.toY - lean.y) * (1 - Math.exp(-step * 3));
    if (!options.calm) rush += ((scrollY - scrolled) / innerHeight / Math.max(step, 0.008) - rush) * (1 - Math.exp(-step * 6));
    scrolled = scrollY;
    gears += step * (options.calm ? 0 : 0.35 + rush * 2.2);

    for (const [name, { object, home, away }] of Object.entries(parts)) {
      const [lag, turn] = LEAVE[name as keyof typeof parts];
      const gone = settle(clamp(open * 1.42 - lag, 0, 1));
      object.position.copy(home).addScaledVector(away, gone);
      object.rotation.z = turn * gone;
    }
    machine.rotation.set(
      s.pitch + Math.sin(time * 0.5) * 0.025 + lean.y * 0.16, s.yaw + Math.sin(time * 0.37) * 0.05 + lean.x * 0.26, Math.sin(time * 0.29) * 0.015);
    const away = Math.max(1 - s.logo, 0), hidden = 1 - smoothstep(away, 0.25, 1);
    machine.visible = hidden < 1;
    machine.position.z = -13 * hidden;
    logo.visible = s.logo > 0;
    logo.rotation.copy(machine.rotation);
    lava.uniforms.heat.value = 1 + away;
    lava.uniforms.time.value = time;
    // The outer bars go up and the middle one down, along their own slant.
    bars.forEach((bar, i) => {
      const drawn = Math.max(clamp(away * 1.5 - [0, 0.18, 0.09][i]!, 0, 1) ** 2 * 11, intro.open * [1.6, 2.6, 2.1][i]!) * (i === 1 ? -1 : 1);
      bar.position.set(drawn * 0.18, drawn, 0);
    });
    wall.rotation.set(lean.y * 0.05, lean.x * 0.07, 0);
    for (const { ringOf, pace } of rings) ringOf.rotation.z = (time + gears * 3) * pace;
    wheel.rotation.z = lockPart.rotation.z + s.turn * TAU * 0.25 + gears * 0.05;
    lockPart.rotation.z = 0;
    // Straight in front of its keyhole until the tip is out, and only then free to float.
    const out = 1 - s.keys, free = smoothstep(out, 0.75, 1);
    [parts.owner, parts.agent].forEach(({ object }, i) => {
      const turn = (i ? -1 : 1) * s.turn * Math.PI * 0.5;
      keyholes[i]!.rotation.z = turn;
      object.position.z += out * 1.1 + free * Math.sin(time * 0.9 + i * 2) * 0.07;
      object.position.y += free * Math.sin(time * 0.7 + i * 2.4) * 0.03;
      object.rotation.z = turn + free * Math.sin(time * 0.5 + i) * 0.3;
    });
    // Bolts fire one after another, not all at once.
    bolts.forEach((piece, i) => (piece.position.x = lerp(1.72, 2.12, settle(clamp(s.locked * 1.7 - i * 0.1, 0, 1)) * (1 - open))));
    for (const leaf of blades) leaf.rotation.z = s.iris * 0.86;
    for (let i = 0; i < train.count; i++) {
      const a = (i / train.count) * TAU;
      pose.position.set(Math.cos(a) * 1.757, Math.sin(a) * 1.757, 0.76);
      pose.rotation.set(0, 0, (i % 2 ? -1 : 1) * gears + (i % 2 ? Math.PI / 12 : 0) + a);
      pose.scale.setScalar(1);
      pose.updateMatrix();
      train.setMatrixAt(i, pose.matrix);
    }
    train.instanceMatrix.needsUpdate = true;
    needle.rotation.z = Math.PI * (1.25 - 1.5 * (0.4 + 0.6 * smoothstep(s.flow, 0.2, 0.95) + Math.sin(time * 9) * 0.004));
    handle.rotation.y = s.flow * TAU * 1.5;

    const warmth = 1 - s.cold * 0.92;
    glow.intensity = 17 * Math.max(1 - hidden, s.logo) * warmth * (1 - open * 0.6) * (1 - s.iris * 0.6) * (1 + Math.sin(time * 1.7) * 0.08);
    scene.environmentIntensity = 0.72 - s.cold * 0.34;
    sun.intensity = 2.4 - s.cold * 1.2;
    stone.emissiveIntensity = warmth;
    windows.material.color.setRGB(2.4, 0.55, 0.14).multiplyScalar(warmth * (0.8 + Math.sin(time * 2.1) * 0.08));
    conduit.material.color.setRGB(2.2, 0.4, 0.1).multiplyScalar(warmth * (0.65 + Math.sin(time * 3.2) * 0.35));
    smoke.forEach((sheet, i) => {
      sheet.rotation.z = i * 2 + time * (i % 2 ? 0.02 : -0.015);
      sheet.material.color.copy(haze.material.color).multiplyScalar(i === 2 ? 0.5 : 1.3);
    });
    haze.material.color.setRGB(0.05, 0.014, 0.009).lerp(color.setRGB(0.01, 0.016, 0.024), s.cold);

    // Money
    plates.forEach((p, i) => {
      const t = i < LEAVING ? clamp(s.flow * 1.7 - p.order * 0.7, 0, 1) : 0;
      const a = p.angle + time * 0.25;
      pose.position.set(Math.cos(a) * p.radius, Math.sin(a) * p.radius, p.z).add(parts.core.object.position);
      pose.rotation.set(p.tilt, p.tilt * 1.4, a);
      if (t > 0) {
        const b = p.angle + time * 0.7;
        route.getPoint(t, point).add(orbit.set(Math.cos(b) * p.orbit, Math.sin(b) * p.orbit, 0).multiplyScalar(smoothstep(t, 0.72, 1)));
        pose.position.lerp(point, smoothstep(t, 0, 0.18));
        pose.rotation.x += t * TAU;
      }
      // Money that left is only on screen together with Base.
      const size = 1 - smoothstep(t, 0, 0.2) * (1 - 0.65 * s.base);
      pose.scale.set(p.width * size, p.height * size, 0.035 * size);
      pose.updateMatrix();
      money.setMatrixAt(i, pose.matrix);
      color.lerpColors(deep, bright, p.shade).lerp(ice, s.cold * 0.94).multiplyScalar(1 - s.cold * 0.6);
      money.setColorAt(i, color.lerp(gold, smoothstep(t, 0.35, 0.8)));
    });
    money.instanceMatrix.needsUpdate = true;
    money.instanceColor!.needsUpdate = true;
    goldMetal.opacity = s.base;
    baseFrame.visible = s.base > 0;
    baseFrame.rotation.z = time * 0.1;

    drift.forEach((p, i) => {
      pose.position.set(p.x + Math.sin(time * 0.4 + p.sway) * 0.4, ((p.y + time * p.speed) % 11) - 5.5, p.z);
      pose.rotation.set(0, 0, 0);
      pose.scale.setScalar(p.size * warmth);
      pose.updateMatrix();
      embers.setMatrixAt(i, pose.matrix);
    });
    embers.instanceMatrix.needsUpdate = true;

    // Limits light up one after another.
    arcs.forEach((arc, i) => {
      const share = smoothstep(s.limits * 3 - i, 0, 1) * [0.25, 0.625, 1][i]!;
      arc.geometry.setDrawRange(0, Math.round(share * 160) * 6);
    });

    // The old key
    oldKey.visible = s.oldKey > 0;
    if (oldKey.visible) {
      // Half-clear metal looks like glass, so it mostly grows into place.
      oldMetal.opacity = Math.min(1, s.oldKey * 4);
      oldKey.scale.setScalar(0.75 + s.oldKey * 0.25);
      oldKey.position.set(0, 0.15, 3.4);
      oldKey.rotation.set(0.1, -0.35 + Math.sin(time * 0.6) * 0.12, 0.6);
      for (const { piece, middle, push, spin } of shards) {
        piece.position.copy(middle).addScaledVector(push, s.broken);
        piece.rotation.set(spin.x * s.broken, spin.y * s.broken, spin.z * s.broken);
      }
    }

    // Attacks fly in, meet the crown and leave.
    let impact = 0;
    for (const { shot, wave, start, hit, delay } of ATTACKS) {
      const t = clamp((s.siege - delay) / 0.46, 0, 1), after = clamp((t - 0.5) * 2, 0, 1);
      shot.visible = t > 0 && t < 1;
      wave.visible = after > 0 && after < 1;
      if (t < 0.5) shot.position.lerpVectors(start, hit, (t * 2) ** 2);
      else shot.position.copy(hit).addScaledVector(point.copy(start).sub(hit).multiply(orbit.set(1.1, -0.6, 0.5)), after);
      shot.lookAt(machine.localToWorld(point.copy(t < 0.5 ? hit : start)));
      shot.material.opacity = 1 - after;
      wave.position.copy(hit);
      wave.scale.setScalar(0.15 + after * 0.9);
      wave.material.color.copy(struck).multiplyScalar(2.5 * (1 - after));
      if (after > 0) impact = Math.max(impact, 1 - after);
      const strike = ATTACKS.findIndex((attack) => attack.shot === shot) * SPARKS;
      for (let i = strike; i < strike + SPARKS; i++) {
        const f = flights[i]!, reach = f.speed * (1 - (1 - after) ** 2);
        pose.position.set(hit.x * (1 + reach * 0.12) + f.x * reach, hit.y * (1 + reach * 0.12) + f.y * reach - after * after * 1.8, hit.z + f.z * reach);
        pose.rotation.set(0, 0, Math.atan2(f.y - after * 1.8, f.x));
        pose.scale.setScalar(wave.visible ? f.size * (1 - after) : 0);
        pose.updateMatrix();
        sparks.setMatrixAt(i, pose.matrix);
      }
    }
    sparks.instanceMatrix.needsUpdate = true;
    for (const arc of arcs) arc.material.color.setRGB(0.95, 0.05, 0.015).multiplyScalar(1 + impact * 1.5);
    forged.emissive.copy(struck).multiplyScalar(impact * 0.05);

    // Narrow screens: the machine goes to the top half and the text below it.
    const narrow = !options.card && camera.aspect < 1;
    const fit = narrow ? Math.max(1.15, 0.95 / camera.aspect) * (1 + 0.22 * open) : Math.max(1, 1.5 / camera.aspect);
    camera.position.set(Math.sin(time * 71) * impact * 0.03, Math.sin(time * 83) * impact * 0.03, s.distance * fit);
    // The haze starts behind the machine, however far back a small screen puts the camera.
    fog.near = camera.position.z + 4;
    fog.far = camera.position.z + 19;
    // Sharp at the front of the machine; less blur when it lies open across the screen.
    (lens.uniforms as typeof lens.uniforms & { focus: { value: number } }).focus.value = camera.position.z - 1.4 * (1 - open);
    (lens.uniforms as typeof lens.uniforms & { aperture: { value: number } }).aperture.value = 0.0022 * (1 - open * 0.55);
    const right = options.card ? s.base * 0.14 : narrow ? s.base * 0.16 : -s.side;
    camera.setViewOffset(width, height, right * width, options.card ? 0 : (narrow ? 0.2 : -s.drop) * height, width, height);
    camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    grain.uniforms.time!.value = time % 10;
    parts.core.object.getWorldPosition(point).project(camera);
    (rays.uniforms.from!.value as THREE.Vector2).set((point.x + 1) / 2, (point.y + 1) / 2);
    rays.uniforms.power!.value = 1.1 * (1 - hidden) * warmth * (1 - s.iris * 0.7) * (1 - open * 0.5);
    renderer.shadowMap.needsUpdate = savings < 2;
    composer.render();
    for (const listener of listeners) listener(where);
  });

  return { state, intro, onFrame: (listener) => void listeners.push(listener) };
}
