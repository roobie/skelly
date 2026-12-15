import type { Vec3 } from '@skelly/engine/world';
import { ClampToEdgeWrapping, DataTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';

/** Rim ring proportions of the spill radius; the rim texture fades in just outside the inner edge. */
export const SPILL_RIM_INNER = 0.45;
export const SPILL_RIM_OUTER = 1;
export const SPILL_RIM_SEGMENTS = 32;

interface SatelliteDrop {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

interface Bubble {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

interface SpillFeatures {
  readonly drops: readonly SatelliteDrop[];
  readonly bubbles: readonly Bubble[];
}

interface SpillTexels {
  readonly body: Uint8Array<ArrayBuffer>;
  readonly rim: Uint8Array<ArrayBuffer>;
}

/** Spill textures carry only lightness and coverage, so the content's spill colours alone set the hue. */
export interface SpillTextures {
  readonly body: DataTexture;
  readonly rim: DataTexture;
}

const SPILL_TEXTURE_SIZE = 256;
const BUBBLE_COUNT = 7;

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

/** Noise sampled through two other noise fields, so blotches curl into one another like stirred sludge. */
const sludge = (x: number, y: number): number => {
  const qx = fbm(x * 2.6 + 3.1, y * 2.6 - 1.3, 41);
  const qy = fbm(x * 2.6 - 4.7, y * 2.6 + 2.9, 53);
  return fbm(x * 3.4 + qx * 1.4, y * 3.4 + qy * 1.4, 67);
};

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

const placeBubbles = (): Bubble[] =>
  Array.from({ length: BUBBLE_COUNT }, (_, index) => {
    const angle = hash2(index, 1, 307) * Math.PI * 2;
    // Square root spreads bubbles evenly over the area; the bound keeps them off the lip.
    const distance = Math.sqrt(hash2(index, 2, 307)) * 0.5;
    return {
      x: Math.cos(angle) * distance,
      y: Math.sin(angle) * distance,
      radius: mix(0.022, 0.045, hash2(index, 3, 307)),
    };
  });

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

/** Lightness of bubbles at a point: a bright skin ring with a glint toward one side, dim inside. */
const bubbleLight = (x: number, y: number, bubbles: readonly Bubble[]): { lift: number; core: number } => {
  let lift = 0;
  let core = 0;
  for (const bubble of bubbles) {
    const dx = x - bubble.x;
    const dy = y - bubble.y;
    const d = Math.hypot(dx, dy) / bubble.radius;
    if (d > 1.4) {
      continue;
    }
    const skin = smoothstep(0.35, 0, Math.abs(d - 0.8));
    const glint = smoothstep(0.32, 0, Math.hypot(dx / bubble.radius + 0.35, dy / bubble.radius - 0.35));
    lift = Math.max(lift, skin * 0.3 + glint * 0.45);
    core = Math.max(core, smoothstep(0.8, 0.2, d));
  }
  return { lift, core };
};

const writeSpillTexel = (
  { body, rim }: SpillTexels,
  offset: number,
  [x, y]: readonly [number, number],
  { drops, bubbles }: SpillFeatures,
): void => {
  const r = Math.hypot(x, y);
  const angle = Math.atan2(y, x);
  const broad = fbm(x * 2.8 + 1.4, y * 2.8 - 2.6, 41);
  const fine = fbm(x * 9.5 - 5.2, y * 9.5 + 3.1, 89);
  const edgeBreak = fbm(x * 6.2 - 3.4, y * 6.2 + 6.8, 131);
  const fineBreak = valueNoise(x * 14.5 + 2.1, y * 14.5 - 7.4, 157);
  const wobble = (valueNoise(x * 11.3 + 1.5, y * 11.3 - 3.7, 23) - 0.5) * 0.016;
  const dist = Math.min(r - lobeRadius(x, y, angle), dropDistance(x, y, drops, wobble));
  const inside = smoothstep(0.024, -0.026, dist);

  // Cloudy dark-to-bright blotches, a shadowed trough behind the lip and a raised, lighter lip: a thick, viscous pool.
  const cloud = smoothstep(0.25, 0.75, sludge(x, y));
  const trough = smoothstep(-0.16, -0.07, dist) * smoothstep(-0.02, -0.06, dist);
  const lip = smoothstep(-0.05, -0.012, dist) * inside;
  const { lift, core } = bubbleLight(x, y, bubbles);
  const lightness = clamp(
    mix(0.3, 1, cloud) * mix(0.86, 1.08, fine) * (1 - 0.3 * trough) * (1 - 0.35 * core) + 0.18 * lip + lift,
    0,
    1,
  );

  const rimEnvelope = smoothstep(0.992, 0.955, r);
  const washNoise = mix(0.74, 1.18, broad * 0.5 + fine * 0.5);
  const nearLobe = smoothstep(0.26, 0, Math.max(0, dist));
  const rimCapillary = smoothstep(0.91, 0.965, r) * rimEnvelope;
  const bodyAlpha = inside * mix(0.9, 0.98, cloud);
  const washAlpha = rimEnvelope * (0.14 + 0.095 * nearLobe + 0.045 * rimCapillary) * washNoise;
  const tone = byte(mix(0.55, lightness, inside));

  body[offset] = tone;
  body[offset + 1] = tone;
  body[offset + 2] = tone;
  body[offset + 3] = r < 0.992 ? byte(Math.max(bodyAlpha, washAlpha)) : 0;

  // Broken pale meniscus along the lobes plus a whisper-faint broken trace at the true hazard rim.
  const bandWidth = mix(0.022, 0.044, edgeBreak);
  const lobeBand = smoothstep(-bandWidth * 1.15, -0.004, dist) * smoothstep(bandWidth * 0.75, -0.004, dist);
  const breakMask = smoothstep(0.3, 0.68, edgeBreak * 0.65 + fineBreak * 0.35);
  const brokenEdgeAlpha = lobeBand * breakMask * 0.82;
  const outerBand = smoothstep(0.935, 0.972, r) * smoothstep(0.992, 0.974, r);
  const outerBreak = smoothstep(0.42, 0.82, edgeBreak * 0.55 + fineBreak * 0.45);
  const outerRimAlpha = outerBand * outerBreak * 0.24;
  const rimTone = byte(mix(0.84, 1, fineBreak * 0.6 + edgeBreak * 0.4));
  const innerFade = smoothstep(SPILL_RIM_INNER + 0.02, SPILL_RIM_INNER + 0.07, r);

  rim[offset] = rimTone;
  rim[offset + 1] = rimTone;
  rim[offset + 2] = rimTone;
  rim[offset + 3] = r < 0.992 ? byte(Math.max(brokenEdgeAlpha, outerRimAlpha) * innerFade) : 0;
};

let cachedSpillTexels: SpillTexels | undefined;

const spillTexels = (): SpillTexels => {
  if (cachedSpillTexels) {
    return cachedSpillTexels;
  }
  const features: SpillFeatures = { drops: findSatelliteDrops(), bubbles: placeBubbles() };
  const texels: SpillTexels = {
    body: new Uint8Array(SPILL_TEXTURE_SIZE * SPILL_TEXTURE_SIZE * 4),
    rim: new Uint8Array(SPILL_TEXTURE_SIZE * SPILL_TEXTURE_SIZE * 4),
  };
  for (let py = 0; py < SPILL_TEXTURE_SIZE; py++) {
    const y = ((py + 0.5) / SPILL_TEXTURE_SIZE) * 2 - 1;
    for (let px = 0; px < SPILL_TEXTURE_SIZE; px++) {
      const x = ((px + 0.5) / SPILL_TEXTURE_SIZE) * 2 - 1;
      writeSpillTexel(texels, (py * SPILL_TEXTURE_SIZE + px) * 4, [x, y], features);
    }
  }
  cachedSpillTexels = texels;
  return texels;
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

export const createSpillTextures = (): SpillTextures => {
  const texels = spillTexels();
  return { body: createSpillTexture(texels.body), rim: createSpillTexture(texels.rim) };
};

/** A fixed turn per spill position, so neighbouring spills don't share one outline. */
export const spillRotation = (pos: Readonly<Vec3>): number => {
  const ix = Math.round(pos[0] * 16);
  const iy = Math.round(pos[1] * 16);
  const iz = Math.round(pos[2] * 16);
  return hash2(ix ^ Math.imul(iy, 31), iz, 211) * Math.PI * 2;
};
