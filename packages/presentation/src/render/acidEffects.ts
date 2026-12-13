import type { ActorDef } from '@skelly/engine/content';
import { Rng } from '@skelly/engine/math';
import type { ColumnReveal } from '@skelly/engine/mesh';
import type { AcidDisk, AcidGlobState, Actor } from '@skelly/engine/sim';
import type { Vec3 } from '@skelly/engine/world';
import {
  CircleGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  DoubleSide,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  SphereGeometry,
  SRGBColorSpace,
} from 'three';
import type { DrawnAnchors } from './mobActors.ts';
import { ShotGlobs } from './shotGlobs.ts';

type Appearance = NonNullable<ActorDef['acidSpit']>['presentation'];

/** A falling acid droplet; it vanishes once it drops below the floor its body stood on. Metres. */
interface Droplet {
  readonly mesh: Mesh<SphereGeometry, MeshBasicMaterial>;
  readonly velocity: [number, number, number];
  readonly floor: number;
}

interface DropletSpec {
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly color: string;
  readonly sizeMetres: number;
  readonly floor: number;
}

type PuddleMesh = Mesh<CircleGeometry, MeshBasicMaterial> & { rim?: Mesh<RingGeometry, MeshBasicMaterial> };

interface SatelliteDrop {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

interface SpillTexels {
  readonly body: Uint8Array<ArrayBuffer>;
  readonly rim: Uint8Array<ArrayBuffer>;
}

const SPILL_TEXTURE_SIZE = 256;
const SPILL_RIM_INNER = 0.45;
const SPILL_RIM_OUTER = 1;
const SPILL_RIM_SEGMENTS = 32;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

const byte = (value: number): number => Math.round(clamp(value, 0, 1) * 255);

const hash2 = (x: number, y: number, seed: number): number => {
  let h = Math.imul(x, 374_761_393) ^ Math.imul(y, 668_265_263) ^ Math.imul(seed, 2_246_822_519);
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177);
  return ((h ^ (h >>> 16)) >>> 0) / 4_294_967_296;
};

const valueNoise = (x: number, y: number, seed: number): number => {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const tx = fx * fx * (3 - 2 * fx);
  const ty = fy * fy * (3 - 2 * fy);
  const a = mix(hash2(ix, iy, seed), hash2(ix + 1, iy, seed), tx);
  const b = mix(hash2(ix, iy + 1, seed), hash2(ix + 1, iy + 1, seed), tx);
  return mix(a, b, ty);
};

const fbm = (x: number, y: number, seed: number): number =>
  valueNoise(x, y, seed) * 0.55 +
  valueNoise(x * 2.07 + 7.3, y * 2.07 - 4.1, seed + 17) * 0.3 +
  valueNoise(x * 4.21 - 2.9, y * 4.21 + 9.7, seed + 31) * 0.15;

const lobeRadius = (x: number, y: number, angle: number): number => {
  const warp = (valueNoise(x * 3.1 + 4.2, y * 3.1 - 1.7, 7) - 0.5) * 0.085;
  const fine = (valueNoise(x * 6.8 - 2.3, y * 6.8 + 5.1, 13) - 0.5) * 0.032;
  const raw =
    0.77 +
    0.044 * Math.sin(angle - 0.65) +
    0.068 * Math.sin(angle * 2 + 0.55) +
    0.062 * Math.cos(angle * 3 - 1.25) +
    0.042 * Math.sin(angle * 5 + 2.15) +
    0.022 * Math.cos(angle * 7 - 0.9) +
    warp +
    fine;
  // Soft ceiling keeps lobes rounded strictly inside the hazard radius, leaving room for the broken edge and wash.
  const capped = raw > 0.89 ? 0.89 + 0.045 * Math.tanh((raw - 0.89) / 0.045) : raw;
  return Math.max(0.56, capped);
};

const findSatelliteDrops = (): SatelliteDrop[] => {
  const radii = [0.044, 0.052, 0.038];
  const drops: SatelliteDrop[] = [];
  const sectorWidth = (Math.PI * 2) / radii.length;
  for (const [sector, radius] of radii.entries()) {
    let bestAngle = sector * sectorWidth;
    let bestEdge = 1;
    for (let step = 0; step < 24; step++) {
      const angle = (sector + (step + 0.5) / 24) * sectorWidth;
      const edge = lobeRadius(Math.cos(angle) * 0.75, Math.sin(angle) * 0.75, angle);
      if (edge < bestEdge) {
        bestEdge = edge;
        bestAngle = angle;
      }
    }
    if (bestEdge < 0.77) {
      const distance = Math.min(0.86, Math.max(0.71, bestEdge + 0.095));
      drops.push({ x: Math.cos(bestAngle) * distance, y: Math.sin(bestAngle) * distance, radius });
    }
  }
  return drops;
};

const dropDistance = (x: number, y: number, drops: readonly SatelliteDrop[], wobble: number): number => {
  let best = 1;
  for (const drop of drops) {
    const distance = Math.hypot(x - drop.x, y - drop.y) - drop.radius + wobble;
    if (distance < best) {
      best = distance;
    }
  }
  return best;
};

const writeSpillTexel = (
  body: Uint8Array<ArrayBuffer>,
  rim: Uint8Array<ArrayBuffer>,
  offset: number,
  x: number,
  y: number,
  drops: readonly SatelliteDrop[],
): void => {
  const r = Math.hypot(x, y);
  const angle = Math.atan2(y, x);
  const broad = fbm(x * 2.8 + 1.4, y * 2.8 - 2.6, 41);
  const fine = fbm(x * 7.6 - 5.2, y * 7.6 + 3.1, 67);
  const vein = Math.abs(fbm(x * 4.5 + 8.1, y * 4.5 + 1.9, 97) * 2 - 1);
  const edgeBreak = fbm(x * 6.2 - 3.4, y * 6.2 + 6.8, 131);
  const fineBreak = valueNoise(x * 14.5 + 2.1, y * 14.5 - 7.4, 157);
  const wobble = (valueNoise(x * 11.3 + 1.5, y * 11.3 - 3.7, 23) - 0.5) * 0.016;
  const dist = Math.min(r - lobeRadius(x, y, angle), dropDistance(x, y, drops, wobble));

  const inside = smoothstep(0.024, -0.026, dist);
  const swirl = smoothstep(0.06, 0.42, vein);
  const depthBias = smoothstep(0.15, -0.45, dist);
  const edgeLift = smoothstep(-0.14, -0.01, dist) * inside;
  const mottle = clamp(
    (broad * 0.55 + fine * 0.45) * (0.45 + 0.55 * swirl) - depthBias * 0.18 + edgeLift * 0.16 + 0.14,
    0,
    1,
  );

  // Pull dark mottles toward deep russet while keeping lighter mottles warm ochre under the pool color.
  const bodyR = mix(0.44, 1, mottle);
  const bodyG = mix(0.28, 0.96, mottle * (0.65 + 0.35 * mottle));
  const bodyB = mix(0.22, 0.8, mottle);
  const rimEnvelope = smoothstep(0.992, 0.955, r);
  const washNoise = mix(0.74, 1.18, broad * 0.5 + fine * 0.5);
  const nearLobe = smoothstep(0.26, 0, Math.max(0, dist));
  const rimCapillary = smoothstep(0.91, 0.965, r) * rimEnvelope;
  const bodyAlpha = inside * mix(0.84, 0.95, 1 - mottle * 0.65);
  const washAlpha = rimEnvelope * (0.14 + 0.095 * nearLobe + 0.045 * rimCapillary) * washNoise;

  body[offset] = byte(mix(0.72, bodyR, inside));
  body[offset + 1] = byte(mix(0.56, bodyG, inside));
  body[offset + 2] = byte(mix(0.4, bodyB, inside));
  body[offset + 3] = r < 0.992 ? byte(Math.max(bodyAlpha, washAlpha)) : 0;

  // Broken pale-amber meniscus along the lobes plus a whisper-faint broken trace at the true hazard rim.
  const bandWidth = mix(0.022, 0.044, edgeBreak);
  const lobeBand = smoothstep(-bandWidth * 1.15, -0.004, dist) * smoothstep(bandWidth * 0.75, -0.004, dist);
  const breakMask = smoothstep(0.3, 0.68, edgeBreak * 0.65 + fineBreak * 0.35);
  const brokenEdgeAlpha = lobeBand * breakMask * 0.82;
  const outerBand = smoothstep(0.935, 0.972, r) * smoothstep(0.992, 0.974, r);
  const outerBreak = smoothstep(0.42, 0.82, edgeBreak * 0.55 + fineBreak * 0.45);
  const outerRimAlpha = outerBand * outerBreak * 0.24;
  const rimTone = mix(0.84, 1, fineBreak * 0.6 + edgeBreak * 0.4);
  const innerFade = smoothstep(0.47, 0.52, r);

  rim[offset] = byte(rimTone);
  rim[offset + 1] = byte(rimTone * 0.97);
  rim[offset + 2] = byte(rimTone * 0.9);
  rim[offset + 3] = r < 0.992 ? byte(Math.max(brokenEdgeAlpha, outerRimAlpha) * innerFade) : 0;
};

let cachedSpillTexels: SpillTexels | undefined;

const spillTexels = (): SpillTexels => {
  if (cachedSpillTexels) {
    return cachedSpillTexels;
  }
  const drops = findSatelliteDrops();
  const body = new Uint8Array(SPILL_TEXTURE_SIZE * SPILL_TEXTURE_SIZE * 4);
  const rim = new Uint8Array(SPILL_TEXTURE_SIZE * SPILL_TEXTURE_SIZE * 4);
  for (let py = 0; py < SPILL_TEXTURE_SIZE; py++) {
    const y = ((py + 0.5) / SPILL_TEXTURE_SIZE) * 2 - 1;
    for (let px = 0; px < SPILL_TEXTURE_SIZE; px++) {
      const x = ((px + 0.5) / SPILL_TEXTURE_SIZE) * 2 - 1;
      writeSpillTexel(body, rim, (py * SPILL_TEXTURE_SIZE + px) * 4, x, y, drops);
    }
  }
  cachedSpillTexels = { body, rim };
  return cachedSpillTexels;
};

const createSpillTexture = (data: Uint8Array<ArrayBuffer>): DataTexture => {
  const texture = new DataTexture(data, SPILL_TEXTURE_SIZE, SPILL_TEXTURE_SIZE);
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
};

const spillRotation = (pos: Readonly<Vec3>): number => {
  const ix = Math.round(pos[0] * 16);
  const iy = Math.round(pos[1] * 16);
  const iz = Math.round(pos[2] * 16);
  return hash2(ix ^ Math.imul(iy, 31), iz, 211) * Math.PI * 2;
};

export class AcidEffects {
  readonly group = new Group();
  private readonly geometry = new SphereGeometry(1, 8, 6);
  private readonly globs: ShotGlobs;
  private readonly splashes: { mesh: Mesh<SphereGeometry, MeshBasicMaterial>; age: number; look: Appearance }[] = [];

  private readonly rimGeometry = new RingGeometry(SPILL_RIM_INNER, SPILL_RIM_OUTER, SPILL_RIM_SEGMENTS);
  private readonly reveal: ColumnReveal;
  private readonly puddleGeometry = new CircleGeometry(1, 24);
  private readonly spillTexture: DataTexture;
  private readonly rimTexture: DataTexture;
  private readonly puddles: PuddleMesh[] = [];

  private readonly droplets: Droplet[] = [];
  private readonly dropletMaterials = new Map<string, MeshBasicMaterial>();
  private readonly dripDue = new WeakMap<Actor, number>();
  private readonly rng: Rng;

  private readonly blockSize: number;
  private readonly gravityMetresPerSimSecondSquared: number;

  constructor(blockSize: number, gravityMetresPerSimSecondSquared: number, seed: number, reveal: ColumnReveal) {
    this.reveal = reveal;
    this.blockSize = blockSize;
    this.gravityMetresPerSimSecondSquared = gravityMetresPerSimSecondSquared;
    this.rng = Rng.stream(seed, 'acid-effects');
    const texels = spillTexels();
    this.spillTexture = createSpillTexture(texels.body);
    this.rimTexture = createSpillTexture(texels.rim);
    this.globs = new ShotGlobs(blockSize);
    this.group.add(this.globs.group);
  }

  private droplet({ position, velocity, color, sizeMetres, floor }: DropletSpec): void {
    let material = this.dropletMaterials.get(color);
    if (!material) {
      material = new MeshBasicMaterial({ color });
      this.dropletMaterials.set(color, material);
    }
    const mesh = new Mesh(this.geometry, material);
    mesh.position.set(...position);
    mesh.scale.setScalar(sizeMetres);
    this.group.add(mesh);
    this.droplets.push({ mesh, velocity: [...velocity], floor });
  }

  /** The acid sac bursting as its bearer dies: droplets thrown out from `position` (metres). Presentation only. */
  deathSplash(position: Vec3, actor: Actor): void {
    const body = actor.type.acidBody;
    if (!body) {
      return;
    }
    const { droplets, speedMetresPerRealSecond, slowestSpeedFraction, sizeMetres } = body.deathSplash;
    const floor = actor.body.pos[1] * this.blockSize;
    for (let index = 0; index < droplets; index++) {
      const azimuth = this.rng.range(0, 2 * Math.PI);
      const rise = this.rng.range(-0.2, 1);
      const across = Math.sqrt(1 - rise * rise);
      const speed = speedMetresPerRealSecond * this.rng.range(slowestSpeedFraction, 1);
      this.droplet({
        position,
        velocity: [Math.cos(azimuth) * across * speed, rise * speed, Math.sin(azimuth) * across * speed],
        color: body.color,
        sizeMetres,
        floor,
      });
    }
  }

  /** Acid dripping from each drawn acid mouth at its content rate. Presentation only. */
  private drip(anchors: Iterable<DrawnAnchors>, dt: number): void {
    for (const { actor, mouth } of anchors) {
      const body = actor.type.acidBody;
      if (!(body && mouth)) {
        continue;
      }
      let due = (this.dripDue.get(actor) ?? this.rng.range(0, 1)) - dt * body.drips.perRealSecond;
      while (due <= 0) {
        this.droplet({
          position: mouth,
          velocity: [0, 0, 0],
          color: body.color,
          sizeMetres: body.drips.sizeMetres,
          floor: actor.body.pos[1] * this.blockSize,
        });
        due += 1;
      }
      this.dripDue.set(actor, due);
    }
  }

  private fall(dt: number): void {
    for (let index = this.droplets.length - 1; index >= 0; index--) {
      const { mesh, velocity, floor } = this.droplets[index]!;
      velocity[1] -= this.gravityMetresPerSimSecondSquared * dt;
      mesh.position.x += velocity[0] * dt;
      mesh.position.y += velocity[1] * dt;
      mesh.position.z += velocity[2] * dt;
      if (mesh.position.y < floor) {
        mesh.removeFromParent();
        this.droplets.splice(index, 1);
      }
    }
  }

  /** Live acid droplets (drips and splash), for tests and the smoke flow. */
  dropletCount(): number {
    return this.droplets.length;
  }

  splash(position: Vec3, look: Appearance): void {
    const mesh = new Mesh(
      this.geometry,
      new MeshBasicMaterial({ color: look.color, transparent: true, depthWrite: false }),
    );
    mesh.position.set(position[0] * this.blockSize, position[1] * this.blockSize, position[2] * this.blockSize);
    mesh.scale.setScalar(look.radiusMetres);
    this.group.add(mesh);
    this.splashes.push({ mesh, age: 0, look });
  }

  /** Drips from the drawn acid mouths, then moves and expires every droplet. Presentation only. */
  syncDroplets(anchors: Iterable<DrawnAnchors>, dt: number): void {
    this.drip(anchors, dt);
    this.fall(dt);
  }

  private syncRim(mesh: PuddleMesh, state: Readonly<AcidDisk>): void {
    // Publication admits contact before every column beneath a disk has a drawable mesh.
    mesh.visible = !state.persistent || state.floor.every(({ cell }) => this.reveal.isRevealed(cell[0], cell[2]));
    const map = state.persistent ? this.spillTexture : null;
    if (mesh.material.map !== map) {
      mesh.material.map = map;
      mesh.material.transparent = state.persistent;
      mesh.material.depthWrite = !state.persistent;
      mesh.material.needsUpdate = true;
    }
    mesh.rotation.z = state.persistent ? spillRotation(state.pos) : 0;
    if (!state.persistent) {
      if (mesh.rim) {
        mesh.rim.visible = false;
      }
      return;
    }
    if (!mesh.rim) {
      mesh.rim = new Mesh(
        this.rimGeometry,
        new MeshBasicMaterial({
          map: this.rimTexture,
          transparent: true,
          depthWrite: false,
          side: DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      mesh.add(mesh.rim);
    }
    mesh.rim.visible = true;
    mesh.rim.material.color.set(state.rimColor);
  }

  sync(
    states: readonly Readonly<AcidGlobState>[],
    puddles: readonly Readonly<AcidDisk>[],
    types: ReadonlyMap<string, ActorDef>,
    dt: number,
  ): void {
    while (this.puddles.length > puddles.length) {
      const mesh = this.puddles.pop()!;
      mesh.removeFromParent();
      mesh.rim?.material.dispose();
      mesh.material.dispose();
    }
    for (const [index, state] of puddles.entries()) {
      let mesh = this.puddles[index];
      if (!mesh) {
        mesh = new Mesh(
          this.puddleGeometry,
          new MeshBasicMaterial({
            side: DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          }),
        );
        mesh.rotation.x = -Math.PI / 2;
        this.group.add(mesh);
        this.puddles.push(mesh);
      }
      this.syncRim(mesh, state);
      mesh.material.color.set(state.color);
      mesh.scale.setScalar(state.radiusMetres);
      mesh.position.set(state.pos[0] * this.blockSize, state.pos[1] * this.blockSize, state.pos[2] * this.blockSize);
    }
    this.globs.sync(states, (state) => types.get(state.type)!.acidSpit!.presentation);
    for (let index = this.splashes.length - 1; index >= 0; index--) {
      const splash = this.splashes[index]!;
      splash.age += dt;
      const fraction = Math.min(1, splash.age / splash.look.splashRealSeconds);
      splash.mesh.scale.setScalar(
        splash.look.radiusMetres + fraction * (splash.look.splashRadiusMetres - splash.look.radiusMetres),
      );
      splash.mesh.material.opacity = 1 - fraction;
      if (fraction === 1) {
        splash.mesh.removeFromParent();
        splash.mesh.material.dispose();
        this.splashes.splice(index, 1);
      }
    }
  }

  dispose(): void {
    this.geometry.dispose();
    this.puddleGeometry.dispose();
    this.rimGeometry.dispose();
    this.spillTexture.dispose();
    this.rimTexture.dispose();
    for (const mesh of this.puddles) {
      mesh.rim?.material.dispose();
      mesh.material.dispose();
    }
    this.puddles.length = 0;
    this.globs.dispose();
    for (const { mesh } of this.splashes) {
      mesh.material.dispose();
    }
    this.splashes.length = 0;
    for (const material of this.dropletMaterials.values()) {
      material.dispose();
    }
    this.dropletMaterials.clear();
    this.droplets.length = 0;
    this.group.clear();
  }
}
