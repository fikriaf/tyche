// Cooled lava for the 3D logo: dark, broken rock with fire in its cracks.
// The cracks are worked out in space, not on a flat picture, so they run on around every edge.
import * as THREE from "three";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { TessellateModifier } from "three/addons/modifiers/TessellateModifier.js";
import { mergeVertices, toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

/** Breaks the smooth faces and edges of a shape into rock. */
export function rough(smooth: THREE.BufferGeometry, grit: number) {
  smooth.deleteAttribute("uv");
  smooth.deleteAttribute("normal");
  const rock = new TessellateModifier(grit, 14).modify(smooth);
  const points = rock.getAttribute("position") as THREE.BufferAttribute;
  const noise = new ImprovedNoise(), at = new THREE.Vector3();
  const wave = (scale: number, shift: number) => noise.noise(at.x * scale + shift, at.y * scale + shift, at.z * scale + shift);
  for (let i = 0; i < points.count; i++) {
    at.fromBufferAttribute(points, i);
    const [x, y, z] = [3, 17, 41].map((shift) => 0.035 * wave(1.9, shift) + 0.045 * wave(4.7, shift) + 0.02 * wave(11, shift));
    points.setXYZ(i, at.x + x!, at.y + y!, at.z + z!);
  }
  return toCreasedNormals(mergeVertices(rock, 1e-4).toNonIndexed(), 0.5);
}

export function magma() {
  const uniforms = { time: { value: 0 }, heat: { value: 1 } };
  const material = new THREE.MeshStandardMaterial({ color: 0x3a2e2b, roughness: 0.9, metalness: 0.05 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRock;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRock = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", /* glsl */ `#include <common>
        varying vec3 vRock;
        uniform float time, heat;
        vec3 scatter(vec3 p) {
          p = fract(p * vec3(0.1031, 0.1030, 0.0973));
          p += dot(p, p.yxz + 33.33);
          return fract((p.xxy + p.yxx) * p.zyx);
        }
        float soft(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          vec2 o = vec2(0.0, 1.0);
          return mix(
            mix(mix(scatter(i).x, scatter(i + o.yxx).x, f.x), mix(scatter(i + o.xyx).x, scatter(i + o.yyx).x, f.x), f.y),
            mix(mix(scatter(i + o.xxy).x, scatter(i + o.yxy).x, f.x), mix(scatter(i + o.xyy).x, scatter(i + o.yyy).x, f.x), f.y), f.z);
        }
        float grain(vec3 p) { return 0.5 * soft(p) + 0.28 * soft(p * 2.1) + 0.14 * soft(p * 4.3) + 0.08 * soft(p * 9.1); }
        /** 0 where two stones meet, more towards the middle of a stone. */
        float seam(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          vec2 near = vec2(8.0);
          for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
            vec3 o = vec3(x, y, z), to = o + scatter(i + o) - f;
            float d = dot(to, to);
            near = d < near.x ? vec2(d, near.x) : vec2(near.x, min(near.y, d));
          }
          return sqrt(near.y) - sqrt(near.x);
        }`)
      .replace("#include <color_fragment>", /* glsl */ `#include <color_fragment>
        float dust = grain(vRock * 5.0);
        vec3 bent = vRock + 0.22 * (vec3(soft(vRock * 2.6), soft(vRock * 2.6 + 7.0), soft(vRock * 2.6 + 19.0)) - 0.5);
        float wide = seam(bent * 1.45), fine = seam(bent * 4.2 + 5.0);
        // Hot and cooler places wander slowly, and the lower ends are hottest.
        float molten = heat * clamp(1.25 * soft(vRock * 0.9 + vec3(0.0, time * 0.16, time * 0.05)) - 0.12 * vRock.y - 0.12, 0.0, 1.4);
        float river = 1.0 - smoothstep(0.0, 0.03 + 0.05 * molten, wide + 0.05 * (dust - 0.5));
        float vein = (1.0 - smoothstep(0.0, 0.05, fine)) * smoothstep(0.75, 1.2, molten);
        // Lava creeps down in the cracks: plates of cooling skin with fire between them.
        vec3 creep = vec3(vRock.x * 5.0, vRock.y * 3.2 + time * 0.3, vRock.z * 5.0);
        float skin = smoothstep(0.38, 0.68, 0.7 * soft(creep) + 0.3 * soft(creep * 2.9));
        float fire = max(river * (1.15 - 0.7 * skin), 0.45 * vein);
        // Big stones, smaller stones on them, then pits and grit.
        float height = 0.13 * smoothstep(0.0, 0.32, wide) + 0.045 * smoothstep(0.0, 0.2, fine) + 0.07 * dust + 0.012 * soft(vRock * 34.0);
        // Ash on the high places, soot in the cracks.
        diffuseColor.rgb *= (0.25 + 1.5 * dust * dust) * (0.35 + 0.65 * smoothstep(0.0, 0.25, wide)) * (0.6 + 0.4 * smoothstep(0.0, 0.12, fine));`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(0.95, 0.5, smoothstep(0.45, 0.75, dust));")
      .replace("#include <normal_fragment_maps>", /* glsl */ `#include <normal_fragment_maps>
        {
          vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
          vec3 r1 = cross(dy, normal), r2 = cross(normal, dx);
          float det = dot(dx, r1);
          normal = normalize(abs(det) * normal - sign(det) * (dFdx(height) * r1 + dFdy(height) * r2));
        }`)
      .replace("#include <emissivemap_fragment>", /* glsl */ `#include <emissivemap_fragment>
        float power = fire * (0.12 + molten);
        totalEmissiveRadiance += vec3(1.0, 0.13, 0.02) * power * 1.25 + vec3(0.9, 0.42, 0.08) * pow(power, 4.0) * 0.5;
        // The walls of a crack catch its light.
        totalEmissiveRadiance += vec3(0.8, 0.07, 0.012) * exp(-14.0 * wide) * molten * 0.22;
        // A cold light from behind draws the outline, a warm one from below fills the shadows.
        float edge = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.5);
        totalEmissiveRadiance += vec3(0.34, 0.5, 0.72) * edge * smoothstep(-0.2, 0.9, dot(normal, vec3(0.6, 0.75, -0.2))) * 0.9;
        totalEmissiveRadiance += vec3(0.75, 0.16, 0.04) * saturate(-normal.y) * (0.1 + 0.5 * edge) * 0.5;`);
  };
  return { material, uniforms };
}
