import type { GraphicsTuningDef } from '@skelly/engine/content';

type FrameTuning = GraphicsTuningDef['smoke']['frames'];

/** Local CPU lattice noise: the pinned surfaces package exposes shader patches, not a CPU noise function. */
const smokeNoise = (x: number, y: number, seed: number): number => {
  const hash = (a: number, b: number): number => {
    let value = Math.imul(a, 374_761_393) ^ Math.imul(b, 668_265_263) ^ seed;
    value = Math.imul(value ^ (value >>> 13), 1_274_126_177);
    return ((value ^ (value >>> 16)) >>> 0) / 4_294_967_296;
  };
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  return (
    (hash(ix, iy) * (1 - sx) + hash(ix + 1, iy) * sx) * (1 - sy) +
    (hash(ix, iy + 1) * (1 - sx) + hash(ix + 1, iy + 1) * sx) * sy
  );
};

/** @internal Periodic in phase, including its derivatives; the atlas interpolates the final frame back to the first. */
export const smokeFrameAlpha = (tuning: FrameTuning, x: number, y: number, phase: number): number => {
  if (x * x + y * y >= 1) {
    return 0;
  }
  const angle = (phase - Math.floor(phase)) * Math.PI * 2;
  const tx = Math.cos(angle);
  const ty = Math.sin(angle);
  let amount = 0;
  let weight = 1;
  let total = 0;
  let { frequency } = tuning;
  for (let octave = 0; octave < tuning.octaves; octave++) {
    amount += weight * smokeNoise(x * frequency + tx, y * frequency + ty, tuning.seed + octave);
    total += weight;
    weight *= tuning.persistence;
    frequency *= 2;
  }
  const noise = amount / total;
  const radius = Math.hypot(x, y) + (noise - 0.5) * tuning.turbulence;
  const coverage = Math.max(0, 1 - radius);
  return Math.min(1, coverage ** tuning.edgePower * noise);
};

/** Pure packed RGBA atlas; no renderer, DOM, random state or wall clock participates. */
export const generateSmokeFrames = (tuning: FrameTuning): { width: number; height: number; data: Uint8Array } => {
  const width = tuning.frameSize * tuning.frameCount;
  const height = tuning.frameSize;
  const data = new Uint8Array(width * height * 4);
  for (let frame = 0; frame < tuning.frameCount; frame++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < tuning.frameSize; x++) {
        const at = (frame * tuning.frameSize + x + y * width) * 4;
        data[at] = 255;
        data[at + 1] = 255;
        data[at + 2] = 255;
        data[at + 3] = Math.round(
          255 *
            smokeFrameAlpha(
              tuning,
              (2 * x) / (tuning.frameSize - 1) - 1,
              (2 * y) / (height - 1) - 1,
              frame / tuning.frameCount,
            ),
        );
      }
    }
  }
  return { width, height, data };
};
