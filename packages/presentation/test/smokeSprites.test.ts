import { Smoke } from '@skelly/engine/internal/core/smoke.ts';
import type { Vec3 } from '@skelly/engine/world';
import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';
import graphics from '../../mods/skelly.graphics/graphics.json' with { type: 'json' };
import fire from '../../mods/skelly.natural-world/block-materials.json' with { type: 'json' };
import { SmokeSprites } from '../src/render/smokeSprites.ts';

const tuning = {
  ...graphics.graphics[0]!.smoke.billboards,
  maxSprites: 8,
  maxPerCell: 4,
  spritesPerDensity: 2,
  sizeCells: 0.2,
  sizePerDensity: 0.1,
  maxSizeCells: 0.6,
  opacityPerDensity: 0.5,
};
const smokeTuning = fire.fireTuning[0]!.smoke;
const field = (entries: { cell: Vec3; density: number }[]) => {
  const smoke = new Smoke();
  smoke.restoreState({ noiseSeed: 1, transportPhase: 0, remainderGameSeconds: 0, pending: [], entries }, smokeTuning);
  return smoke;
};
const view = new Matrix4().elements;

describe('smoke field billboards', () => {
  it('never places a quad outside occupied cells and reuses its buffers as time and cameras change', () => {
    const occupied: Vec3 = [-2, 1, -4];
    const sprites = new SmokeSprites(tuning);
    const smoke = field([{ cell: occupied, density: 1 }]);
    sprites.sync(smoke, 1);
    expect(sprites.count).toBeGreaterThan(0);
    const { centres, sizes } = sprites;
    for (const time of [0, 0.2, 1.5, 9]) {
      sprites.sync(smoke, 1);
      sprites.update(view, time, 2, 1);
      for (let i = 0; i < sprites.count; i++) {
        const radius = sprites.sizes[i]! / Math.SQRT2;
        for (let axis = 0; axis < 3; axis++) {
          expect(sprites.centres[i * 3 + axis]! - radius).toBeGreaterThanOrEqual(occupied[axis]! - 1e-6);
          expect(sprites.centres[i * 3 + axis]! + radius).toBeLessThanOrEqual(occupied[axis]! + 1 + 1e-6);
        }
      }
    }
    expect(sprites.centres).toBe(centres);
    expect(sprites.sizes).toBe(sizes);
    sprites.sync(field([]), 1);
    expect(sprites.count).toBe(0);
  });

  it('increases population, size and optical opacity with density while respecting the allocation cap', () => {
    const sparse = new SmokeSprites(tuning);
    const dense = new SmokeSprites(tuning);
    sparse.sync(field([{ cell: [0, 0, -4], density: 0.1 }]), 1);
    dense.sync(field([{ cell: [0, 0, -4], density: 1 }]), 1);
    sparse.update(view, 1, 2, 1);
    dense.update(view, 1, 2, 1);
    expect(dense.count).toBeGreaterThanOrEqual(sparse.count);
    expect(dense.sizes[0]).toBeGreaterThan(sparse.sizes[0]!);
    expect(Math.max(...dense.opacities.subarray(0, dense.count))).toBeGreaterThan(
      Math.max(...sparse.opacities.subarray(0, sparse.count)),
    );
    const limited = new SmokeSprites({ ...tuning, maxSprites: 2 });
    limited.measuring = true;
    limited.sync(
      field([
        { cell: [0, 0, 0], density: 100 },
        { cell: [0, 0, -1], density: 100 },
      ]),
      1,
    );
    expect(limited.count).toBeLessThanOrEqual(2);
    expect(limited.count).toBeGreaterThan(0);
    expect(limited.requested).toBeGreaterThan(limited.count);
    expect(limited.refused).toBe(limited.requested - limited.count);
  });

  it('holds motion when the game clock is held and changes it when the clock advances', () => {
    const sprites = new SmokeSprites(tuning);
    sprites.sync(field([{ cell: [0, 0, -2], density: 1 }]), 1);
    sprites.update(view, 1, 2, 1);
    const held = sprites.centres.slice();
    const opacity = sprites.opacities.slice();
    sprites.update(view, 1, 2, 1);
    expect(sprites.centres).toEqual(held);
    expect(sprites.opacities).toEqual(opacity);
    sprites.update(view, 1.2, 2, 1);
    expect(sprites.centres).not.toEqual(held);
  });

  it('bounds projected coverage under zoom without moving a sprite into empty cells', () => {
    const maxScreenFraction = 0.1;
    const projectionY = 10;
    const sprites = new SmokeSprites({ ...tuning, maxScreenFraction });
    sprites.sync(field([{ cell: [0, 0, -1], density: 100 }]), 1);
    sprites.update(view, 1, 2, projectionY);
    expect(sprites.count).toBeGreaterThan(0);
    for (let i = 0; i < sprites.count; i++) {
      const depth = -sprites.centres[i * 3 + 2]!;
      expect((sprites.sizes[i]! * projectionY) / (2 * depth)).toBeLessThanOrEqual(maxScreenFraction + 1e-6);
      expect(sprites.sizes[i]).toBeGreaterThan(0);
    }
  });

  it('sorts the occupied instances back to front for the current camera', () => {
    const sprites = new SmokeSprites(tuning);
    sprites.sync(
      field([
        { cell: [0, 0, -2], density: 1 },
        { cell: [0, 0, -5], density: 1 },
      ]),
      1,
    );
    sprites.update(view, 1, 2, 1);
    expect(sprites.count).toBeGreaterThan(1);
    for (let i = 1; i < sprites.count; i++) {
      expect(sprites.centres[i * 3 + 2]).toBeGreaterThanOrEqual(sprites.centres[(i - 1) * 3 + 2]!);
    }
  });
});
