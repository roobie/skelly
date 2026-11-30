import { describe, expect, it } from 'vitest';
import graphics from '../../mods/skelly.graphics/graphics.json' with { type: 'json' };
import { generateSmokeFrames, smokeFrameAlpha } from '../src/render/smokeFrames.ts';

const tuning = { ...graphics.graphics[0]!.smoke.frames, frameCount: 5, frameSize: 16 };

describe('generated smoke frames', () => {
  it('is pure in its content inputs and generates changing, bounded coverage with clear margins', () => {
    const atlas = generateSmokeFrames(tuning);
    expect(generateSmokeFrames({ ...tuning })).toEqual(atlas);
    expect(generateSmokeFrames({ ...tuning, seed: tuning.seed + 1 }).data).not.toEqual(atlas.data);
    const alphas = atlas.data.filter((_value, index) => index % 4 === 3);
    expect(alphas.some((value) => value > 0)).toBe(true);
    expect(alphas.some((value) => value === 0)).toBe(true);
    const alpha = (frame: number, x: number, y: number) =>
      atlas.data[(y * atlas.width + frame * tuning.frameSize + x) * 4 + 3];
    let changes = false;
    for (let y = 0; y < tuning.frameSize; y++) {
      for (let x = 0; x < tuning.frameSize; x++) {
        changes ||= alpha(0, x, y) !== alpha(1, x, y);
        if (x === 0 || y === 0 || x === tuning.frameSize - 1 || y === tuning.frameSize - 1) {
          expect(alpha(0, x, y)).toBe(0);
        }
      }
    }
    expect(changes).toBe(true);
  });

  it('keeps fractional edge powers finite when turbulence pushes the radius outside the disc', () => {
    const warped = { ...tuning, turbulence: 32, edgePower: 0.5 };
    for (const [x, y, phase] of [
      [0.9, 0, 0],
      [0, 0.9, 0.25],
      [-0.9, 0, 0.5],
      [0, -0.9, 0.75],
    ] as const) {
      const alpha = smokeFrameAlpha(warped, x, y, phase);
      expect(Number.isFinite(alpha)).toBe(true);
      expect(alpha).toBeGreaterThanOrEqual(0);
      expect(alpha).toBeLessThanOrEqual(1);
    }
  });

  it('closes the temporal loop with the same value and slope at either end', () => {
    const phase = 1e-4;
    const at = (t: number) => smokeFrameAlpha(tuning, 0.2, -0.1, t);
    expect(at(1)).toBe(at(0));
    expect(at(1 + phase) - at(1 - phase)).toBeCloseTo(at(phase) - at(-phase), 10);
  });
});
