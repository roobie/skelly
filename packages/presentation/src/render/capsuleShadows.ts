// biome-ignore-all lint/style/noExcessiveClassesPerFile: selector and shader share a fixed-capacity upload contract.
import type { Matrix4, PointLight } from 'three';
import { DataTexture, FloatType, NearestFilter, RGBAFormat, ShaderChunk, Vector3 } from 'three';
import { materialPatch, replaceHook } from './materialPatches.ts';

export interface ShadowCapsule {
  readonly start: Vector3;
  readonly end: Vector3;
  radius: number;
}

export interface CapsuleBody {
  active: boolean;
  readonly owner: number;
  readonly position: Vector3;
  readonly capsules: readonly ShadowCapsule[];
}

export interface CapsuleShadowTuning {
  readonly mobsPerLight: number;
  readonly capsulesPerMob: number;
  readonly emitterRadiusMetres: number;
}

/** @internal Closest points on two finite segments; finite endpoints reject occluders past either end of the light ray. */
export function capsuleVisibility(
  point: Vector3,
  light: Vector3,
  capsule: ShadowCapsule,
  emitterRadius: number,
): number {
  const dx = light.x - point.x;
  const dy = light.y - point.y;
  const dz = light.z - point.z;
  const ex = capsule.end.x - capsule.start.x;
  const ey = capsule.end.y - capsule.start.y;
  const ez = capsule.end.z - capsule.start.z;
  const wx = point.x - capsule.start.x;
  const wy = point.y - capsule.start.y;
  const wz = point.z - capsule.start.z;
  const a = dx * dx + dy * dy + dz * dz;
  if (a === 0) {
    return 1;
  }
  const b = dx * ex + dy * ey + dz * ez;
  const c = ex * ex + ey * ey + ez * ez;
  const d = dx * wx + dy * wy + dz * wz;
  const e = ex * wx + ey * wy + ez * wz;
  const denominator = a * c - b * b;
  let t =
    c > 1e-8 ? Math.max(0, Math.min(1, denominator > 1e-8 ? (a * e - b * d) / denominator : (e + b * 0.5) / c)) : 0;
  let s = (b * t - d) / a;
  if (s <= 0 || s >= 1) {
    return 1;
  }
  t = c > 0 ? Math.max(0, Math.min(1, (b * s + e) / c)) : 0;
  s = (b * t - d) / a;
  if (s <= 0 || s >= 1) {
    return 1;
  }
  const distance = Math.hypot(wx + dx * s - ex * t, wy + dy * s - ey * t, wz + dz * s - ez * t);
  const width = Math.max(1e-5, emitterRadius * s);
  const x = Math.max(0, Math.min(1, (distance - capsule.radius + width) / (2 * width)));
  return x * x * (3 - 2 * x);
}

/** Fixed-capacity insertion selection: ties retain source order, and no frame allocates a sort array. */
export class NearestCapsuleBodies {
  readonly selected: (CapsuleBody | undefined)[];
  private readonly distances: Float64Array;
  count = 0;

  constructor(capacity: number) {
    this.selected = Array.from({ length: capacity });
    this.distances = new Float64Array(capacity);
  }

  update(bodies: readonly CapsuleBody[], light: Pick<PointLight, 'position' | 'distance'>): void {
    this.count = 0;
    this.selected.fill(undefined);
    this.distances.fill(Number.POSITIVE_INFINITY);
    for (const body of bodies) {
      if (!body.active) {
        continue;
      }
      const distance = body.position.distanceToSquared(light.position);
      if (light.distance > 0 && distance > light.distance ** 2) {
        continue;
      }
      let at = 0;
      while (at < this.selected.length && distance >= this.distances[at]!) {
        at += 1;
      }
      if (at === this.selected.length) {
        continue;
      }
      for (let i = this.selected.length - 1; i > at; i--) {
        this.selected[i] = this.selected[i - 1];
        this.distances[i] = this.distances[i - 1]!;
      }
      this.selected[at] = body;
      this.distances[at] = distance;
      this.count = Math.min(this.count + 1, this.selected.length);
    }
  }
}

const POINT_INFO = /getPointLightInfo\([^;]+\);/;
const BEGIN = '#include <lights_fragment_begin>';

/**
 * Capsules travel in one float texture shared by every patched program: as uniform arrays they sat in each lit
 * program's uniform storage, and a software renderer paid for their size on every draw.
 */
export class CapsuleShadows {
  fixtures = false;
  cpuRealMs = 0;
  readonly counts: { value: Int32Array };
  private readonly capsules: { value: DataTexture };
  private readonly texels: Float32Array;
  private readonly viewPoint = new Vector3();
  private readonly nearest: NearestCapsuleBodies;
  private readonly perLight: number;
  readonly patch = materialPatch({
    compile: (shader, _renderer, material) => {
      if (!(shader.fragmentShader.includes(BEGIN) || POINT_INFO.test(shader.fragmentShader))) {
        return;
      }
      shader.uniforms.uCapsules = this.capsules;
      shader.uniforms.uCapsuleCount = this.counts;
      const crowd = material.userData.capsuleCrowd === true;
      if (crowd) {
        shader.vertexShader = `varying float vCapsuleOwner;\n${shader.vertexShader}`;
        shader.vertexShader = replaceHook(
          shader.vertexShader,
          '#include <project_vertex>',
          'vCapsuleOwner = crowdSlot + 1.0;\n#include <project_vertex>',
        );
      }
      shader.fragmentShader = replaceHook(
        shader.fragmentShader,
        '#include <common>',
        `#include <common>
${crowd ? 'varying float vCapsuleOwner;' : ''}
uniform highp sampler2D uCapsules;
uniform int uCapsuleCount[${this.slots}];
float capsuleShadow(int slot, vec3 point, vec3 lamp) {
  float visibility = 1.0;
  vec3 ray = lamp - point;
  float aa = dot(ray, ray);
  if (aa < 1e-8) return 1.0;
  for (int local = 0; local < ${this.perLight}; local++) {
    if (local >= uCapsuleCount[slot]) break;
    vec4 start = texelFetch(uCapsules, ivec2(local, slot * 2), 0);
    vec4 end = texelFetch(uCapsules, ivec2(local, slot * 2 + 1), 0);
    ${crowd ? 'if (abs(end.w - vCapsuleOwner) < 0.5) continue;' : ''}
    vec3 axis = end.xyz - start.xyz;
    vec3 w = point - start.xyz;
    float bb = dot(ray, axis);
    float cc = dot(axis, axis);
    float dd = dot(ray, w);
    float ee = dot(axis, w);
    float denominator = aa * cc - bb * bb;
    float t = cc > 1e-8 ? clamp(denominator > 1e-8 ? (aa * ee - bb * dd) / denominator : (ee + bb * 0.5) / cc, 0.0, 1.0) : 0.0;
    float s = (bb * t - dd) / aa;
    if (s <= 0.0 || s >= 1.0) continue;
    t = cc > 0.0 ? clamp((bb * s + ee) / cc, 0.0, 1.0) : 0.0;
    s = (bb * t - dd) / aa;
    if (s <= 0.0 || s >= 1.0) continue;
    float distance = length(w + ray * s - axis * t);
    float width = max(1e-5, float(${this.tuning.emitterRadiusMetres}) * s);
    visibility = min(visibility, smoothstep(start.w - width, start.w + width, distance));
  }
  return visibility;
}`,
      );
      const patched = (chunk: string) =>
        replaceHook(
          chunk,
          POINT_INFO,
          `$&
if (directLight.visible && any(greaterThan(directLight.color, vec3(0.0))) && uCapsuleCount[UNROLLED_LOOP_INDEX] > 0) {
  directLight.color *= capsuleShadow(UNROLLED_LOOP_INDEX, geometryPosition, pointLight.position);
}`,
        );
      shader.fragmentShader = shader.fragmentShader.includes(BEGIN)
        ? replaceHook(shader.fragmentShader, BEGIN, patched(ShaderChunk.lights_fragment_begin))
        : patched(shader.fragmentShader);
    },
    key: () => `capsule-shadows:${this.slots}:${this.perLight}:${this.tuning.emitterRadiusMetres}`,
  });

  private readonly slots: number;
  private readonly itemSlots: number;
  private readonly tuning: CapsuleShadowTuning;

  constructor(slots: number, itemSlots: number, tuning: CapsuleShadowTuning) {
    this.slots = slots;
    this.itemSlots = itemSlots;
    this.tuning = tuning;
    this.perLight = tuning.mobsPerLight * tuning.capsulesPerMob;
    this.counts = { value: new Int32Array(slots) };
    this.texels = new Float32Array(this.perLight * slots * 2 * 4);
    const texture = new DataTexture(this.texels, this.perLight, slots * 2, RGBAFormat, FloatType);
    texture.minFilter = NearestFilter;
    texture.magFilter = NearestFilter;
    texture.needsUpdate = true;
    this.capsules = { value: texture };
    this.nearest = new NearestCapsuleBodies(tuning.mobsPerLight);
  }

  private uploadBody(body: CapsuleBody, slot: number, initial: number, view: Matrix4): number {
    let count = initial;
    for (const capsule of body.capsules) {
      if (capsule.radius <= 0) {
        continue;
      }
      const start = (2 * slot * this.perLight + count) * 4;
      this.writeTexel(start, this.viewPoint.copy(capsule.start).applyMatrix4(view), capsule.radius);
      this.writeTexel(start + this.perLight * 4, this.viewPoint.copy(capsule.end).applyMatrix4(view), body.owner);
      count += 1;
    }
    return count;
  }

  private writeTexel(at: number, { x, y, z }: Vector3, w: number): void {
    this.texels[at] = x;
    this.texels[at + 1] = y;
    this.texels[at + 2] = z;
    this.texels[at + 3] = w;
  }

  update(
    lights: readonly PointLight[],
    bodies: readonly CapsuleBody[],
    view: Matrix4,
    poseStartedRealMs?: number,
  ): void {
    const startedRealMs = poseStartedRealMs ?? performance.now();
    this.counts.value.fill(0);
    let written = false;
    for (let slot = 0; slot < lights.length; slot++) {
      const light = lights[slot]!;
      if (light.intensity <= 0 || (slot >= this.itemSlots && !this.fixtures)) {
        continue;
      }
      this.nearest.update(bodies, light);
      let count = 0;
      for (let mob = 0; mob < this.nearest.count; mob++) {
        count = this.uploadBody(this.nearest.selected[mob]!, slot, count, view);
      }
      this.counts.value[slot] = count;
      written ||= count > 0;
    }
    // The shader reads only texels under a slot's count, so a frame without capsules leaves stale texels unsent.
    if (written) {
      this.capsules.value.needsUpdate = true;
    }
    this.cpuRealMs = performance.now() - startedRealMs;
  }

  dispose(): void {
    this.capsules.value.dispose();
  }
}
