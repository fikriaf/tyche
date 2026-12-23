// The picture behind the page. The big ring is the treasury and every plate is a
// share of its money. Money on Base sits in the small hot ring.
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

gsap.registerPlugin(ScrollTrigger);

const PLATES = 280;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const rand = (low: number, high: number) => low + Math.random() * (high - low);

export interface Vault {
  follow(): void;
  /** Moves plates so the split matches the real one. */
  show(outside: number, frozen: boolean): void;
  /** An attack flies in and bounces off, or breaks in. */
  attack(blocked: boolean): void;
}

function drawn(width: number, height: number, draw: (g: CanvasRenderingContext2D) => void) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  draw(canvas.getContext("2d")!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const honeycomb = () =>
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

const circuits = () =>
  drawn(128, 512, (g) => {
    g.fillStyle = "#000";
    g.fillRect(0, 0, 128, 512);
    g.strokeStyle = "#ff5a30";
    g.lineWidth = 3;
    for (let line = 0; line < 3; line++) {
      let x = rand(15, 110), y = 512;
      g.beginPath();
      g.moveTo(x, y);
      while (y > rand(0, 260)) {
        g.lineTo(x, (y -= rand(30, 110)));
        const turn = rand(-34, 34);
        x = Math.min(118, Math.max(10, x + turn));
        g.lineTo(x, (y -= Math.abs(turn)));
      }
      g.stroke();
    }
  });

/** Returns null when the browser has no WebGL; the page works the same without it. */
export function createVault(canvas: HTMLCanvasElement, tags: { safe: HTMLElement; out: HTMLElement }): Vault | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  } catch {
    canvas.remove();
    return null;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x1a0302, 9, 34);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 80);
  const ring = new THREE.Vector3(0, 1.05, 0);
  const base = new THREE.Vector3(4.1, 0.75, 0.4);
  const tint = { cold: 0, flash: 0 };

  // Backdrop: a red glow around the ring that goes blue-grey when frozen.
  const backdrop = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: { at: { value: new THREE.Vector2() }, aspect: { value: 1 }, cold: { value: 0 }, flash: { value: 0 } },
      vertexShader: "varying vec2 p; void main(){ p = position.xy; gl_Position = vec4(position.xy, 1., 1.); }",
      fragmentShader: `varying vec2 p; uniform vec2 at; uniform float aspect, cold, flash;
        void main(){
          float d = length((p - at) * vec2(aspect, 1.));
          vec3 warm = mix(vec3(.42,.035,.015), vec3(.012,.0008,.0006), smoothstep(.0, 1.7, d));
          vec3 ice = mix(vec3(.05,.09,.15), vec3(.002,.004,.008), smoothstep(.0, 1.7, d));
          gl_FragColor = vec4(mix(warm, ice, cold) * (1. + flash), 1.);
        }`,
    }),
  );
  backdrop.frustumCulled = false;
  backdrop.renderOrder = -1;
  scene.add(backdrop);

  const light = new THREE.PointLight(0xff4a22, 90, 40, 1.6);
  light.position.copy(ring);
  scene.add(light, new THREE.AmbientLight(0xff6a4a, 0.25));

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(120, 80),
    new THREE.MeshStandardMaterial({ color: 0x5a120a, roughness: 0.55, metalness: 0.4 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -2.7;
  scene.add(floor);

  const pillars = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({
      color: 0x7a1a0e, roughness: 0.7, emissive: 0xffffff, emissiveMap: circuits(), emissiveIntensity: 0.9,
    }),
    46,
  );
  const pose = new THREE.Object3D();
  for (let i = 0; i < pillars.count; i++) {
    const side = i % 2 ? 1 : -1, height = rand(6, 17);
    pose.position.set(side * rand(8.5, 26), height / 2 - 2.7, rand(-24, -5));
    pose.scale.set(rand(1, 2.4), height, rand(1, 2.4));
    pose.updateMatrix();
    pillars.setMatrixAt(i, pose.matrix);
  }
  scene.add(pillars);

  const sparks = new THREE.Points(
    new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute(Array.from({ length: 1500 }, (_, i) => (i % 3 === 1 ? rand(-2.6, 7) : rand(-12, 12))), 3),
    ),
    new THREE.PointsMaterial({ color: 0xffa070, size: 0.035, transparent: true, opacity: 0.8 }),
  );
  scene.add(sparks);

  const plates = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: honeycomb(), transparent: true, opacity: 0.86, side: THREE.DoubleSide, depthWrite: false }),
    PLATES,
  );
  plates.frustumCulled = false;
  scene.add(plates);
  const items = Array.from({ length: PLATES }, (_, i) => {
    const angle = (i / PLATES) * Math.PI * 2 + rand(-0.05, 0.05);
    return {
      angle,
      radius: 1.95 + (Math.random() + Math.random() - 1) * 0.5,
      depth: rand(-0.3, 0.3),
      tilt: rand(-0.5, 0.5),
      width: rand(0.14, 0.42),
      height: rand(0.16, 0.4),
      shade: Math.random(),
      baseAngle: rand(0, Math.PI * 2),
      baseRadius: rand(0.32, 0.72),
      /** 0 in the treasury, 1 on Base. */
      away: 0,
      goal: 0,
    };
  });
  // Leave from the side that faces Base first.
  const leaving = [...items].sort((a, b) => Math.cos(b.angle) - Math.cos(a.angle));

  const wave = new THREE.Mesh(
    new THREE.RingGeometry(0.96, 1, 6),
    new THREE.MeshBasicMaterial({ color: 0xffe0b0, transparent: true, opacity: 0, side: THREE.DoubleSide }),
  );
  wave.position.copy(ring);
  const intruder = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.13),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.4, 2.6), transparent: true, opacity: 0 }),
  );
  scene.add(wave, intruder);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.65, 0.7, 0.55);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---------- camera follows the scroll ----------

  const start = { x: 0, y: 0.5, z: 9.4, lookX: 0, lookY: 0.15 };
  const stops: [string, typeof start][] = [
    ["#agent", { x: 2.2, y: 0.7, z: 7.4, lookX: 1.2, lookY: 0.7 }],
    ["#owner-section", { x: 1.1, y: 1.2, z: 5.9, lookX: 1.9, lookY: 1 }],
    ["#attack", { x: -3.6, y: 0.4, z: 7.2, lookX: -1.9, lookY: 0.9 }],
  ];
  const view = { ...start };
  /** Call once the sections are on the page, because their positions are measured here. */
  function follow() {
    let from = start;
    for (const [trigger, to] of stops) {
      gsap.fromTo(view, { ...from }, {
        ...to,
        ease: "power1.inOut",
        immediateRender: false,
        overwrite: false,
        scrollTrigger: { trigger, start: "top bottom", end: "top 15%", scrub: calm ? true : 1 },
      });
      from = to;
    }
  }

  let wide = 1;
  function resize() {
    const { innerWidth: w, innerHeight: h } = window;
    renderer.setSize(w, h, false);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
    camera.aspect = w / h;
    // Step back on narrow screens so the whole ring fits.
    wide = Math.max(1, 1.25 / camera.aspect);
    base.x = Math.min(4.1, Math.max(1.5, camera.aspect * 2.55));
    base.y = camera.aspect < 1 ? -1.7 : 0.75;
    backdrop.material.uniforms.aspect.value = camera.aspect;
    camera.updateProjectionMatrix();
  }
  addEventListener("resize", resize);
  resize();

  const warm = [new THREE.Color("#e02412"), new THREE.Color("#ff7a45")];
  const hot = new THREE.Color("#ffc14d").multiplyScalar(1.5);
  const ice = new THREE.Color("#7f93ad");
  const color = new THREE.Color();
  const point = new THREE.Vector3();
  const homeAt = new THREE.Vector3();
  let spin = 0, last = performance.now();

  const pin = (tag: HTMLElement, at: THREE.Vector3, down: number) => {
    point.copy(at).setY(at.y - down).project(camera);
    const x = ((point.x + 1) / 2) * innerWidth, y = ((1 - point.y) / 2) * innerHeight;
    tag.style.transform = `translate(${x}px, ${y}px) translate(-50%, 0)`;
    // They label the first screen only.
    tag.style.opacity = String(Math.max(0, 1 - scrollY / (innerHeight * 0.3)));
  };

  function frame(now: number) {
    const step = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!calm) spin += step * 0.12 * (1 - tint.cold);
    items.forEach((p, i) => {
      const a = p.angle + spin, b = p.baseAngle + spin * 4, t = p.away;
      homeAt.set(ring.x + Math.cos(a) * p.radius, ring.y + Math.sin(a) * p.radius, ring.z + p.depth);
      point.set(base.x + Math.cos(b) * p.baseRadius, base.y + Math.sin(b) * p.baseRadius, base.z + p.depth * 0.5);
      pose.position.lerpVectors(homeAt, point, t);
      pose.position.z += Math.sin(t * Math.PI) * 1.6;
      pose.rotation.set(p.tilt * 0.5 + t * Math.PI * 2, p.tilt * 0.7, a + p.tilt);
      const size = 1 - t * 0.35;
      pose.scale.set(p.width * size, p.height * size, 1);
      pose.updateMatrix();
      plates.setMatrixAt(i, pose.matrix);
      color.lerpColors(warm[0], warm[1], p.shade * p.shade).lerp(ice, tint.cold * 0.9).lerp(hot, t);
      plates.setColorAt(i, color.multiplyScalar(1 + tint.flash * 0.8));
    });
    plates.instanceMatrix.needsUpdate = true;
    plates.instanceColor!.needsUpdate = true;
    if (!calm) sparks.rotation.y += step * 0.02;

    camera.position.set(view.x, view.y, view.z * wide);
    camera.lookAt(view.lookX, view.lookY, 0);
    camera.updateMatrixWorld();
    point.copy(ring).project(camera);
    backdrop.material.uniforms.at.value.set(point.x, point.y);
    backdrop.material.uniforms.cold.value = tint.cold;
    backdrop.material.uniforms.flash.value = tint.flash;
    light.color.set(0xff4a22).lerp(ice, tint.cold);
    pin(tags.safe, ring, 0.1);
    pin(tags.out, base, -1.15);
    composer.render();
  }
  renderer.setAnimationLoop(frame);

  if (!calm) gsap.from(items, { radius: () => rand(4, 9), duration: 2.2, ease: "expo.out", stagger: { amount: 0.5, from: "random" } });

  return {
    follow,
    show(outside, frozen) {
      // Any money outside shows at least one plate.
      const count = outside > 0 ? Math.max(1, Math.round(outside * PLATES)) : 0;
      let moved = 0;
      leaving.forEach((p, i) => {
        const goal = i < count ? 1 : 0;
        if (goal === p.goal) return;
        p.goal = goal;
        gsap.to(p, { away: goal, duration: calm ? 0 : 1.7, delay: calm ? 0 : moved++ * 0.02, ease: "power3.inOut", overwrite: "auto" });
      });
      if (tint.cold !== Number(frozen)) gsap.to(tint, { cold: Number(frozen), duration: calm ? 0 : 1.2, overwrite: "auto" });
    },
    attack(blocked) {
      if (calm) return;
      const hit = { x: ring.x - 1.5, y: ring.y + 1.2, z: 0.4 };
      gsap.killTweensOf([intruder.position, intruder.material, wave.scale, wave.material]);
      intruder.position.set(-7, 4, 4);
      intruder.material.opacity = 1;
      const story = gsap.timeline().to(intruder.position, { ...hit, duration: 0.45, ease: "power2.in" });
      if (!blocked) return void story.to(intruder.position, { ...ring, duration: 0.5 });
      wave.scale.setScalar(2);
      story
        .set(wave.material, { opacity: 0.9 })
        .to(wave.scale, { x: 3.6, y: 3.6, duration: 0.9, ease: "power2.out" }, "<")
        .to(wave.material, { opacity: 0, duration: 0.9 }, "<")
        .fromTo(tint, { flash: 1 }, { flash: 0, duration: 0.9, overwrite: false }, "<")
        .to(intruder.position, { x: -5, y: -3.5, z: 5, duration: 1.1, ease: "power1.out" }, "<")
        .to(intruder.material, { opacity: 0, duration: 1.1 }, "<");
    },
  };
}
