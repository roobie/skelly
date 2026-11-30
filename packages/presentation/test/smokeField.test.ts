import { World } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { SmokeField, smokeUniforms } from '../src/render/smokeField.ts';

const tuning = {
  grainBlocks: 1,
  stepGameSeconds: 0.25,
  emissionPerGameSecond: 2,
  riseFraction: 0.12,
  risingShare: 0.08,
  blockedShare: 1,
  spreadNoise: 0.65,
  decayFraction: 0.002,
  cutoff: 0.001,
  sightDepth: 3,
};
const field = (density: number) => {
  const world = new World();
  world.smoke.restoreState(
    {
      noiseSeed: 1,
      transportPhase: 0,
      remainderGameSeconds: 0,
      pending: [],
      entries: [
        { cell: [-1, 2, -1], density },
        { cell: [2, 3, 1], density },
      ],
    },
    tuning,
  );
  return world.smoke;
};

describe('smoke GPU cache', () => {
  it('skips unchanged fields and reuses the texture objects when changed density has the same brick footprint', () => {
    const view = new SmokeField(2048);
    const initial = field(1);
    const traverse = vi.spyOn(initial, 'densityColumns');
    expect(view.sync(initial, 0.5)).toBe(true);
    expect(traverse).toHaveBeenCalled();
    traverse.mockClear();
    expect(smokeUniforms.uSmokeActive.value).toBe(1);
    const { uploads } = view;
    const index = smokeUniforms.uSmokeIndex.value;
    const density = smokeUniforms.uSmokeDensity.value;
    const { version } = density;
    expect(view.sync(initial, 0.5)).toBe(false);
    expect(traverse).not.toHaveBeenCalled();
    expect(view.uploads).toBe(uploads);
    expect(smokeUniforms.uSmokeDensity.value).toBe(density);
    expect(view.sync(field(2), 0.5)).toBe(true);
    expect(smokeUniforms.uSmokeIndex.value).toBe(index);
    expect(smokeUniforms.uSmokeDensity.value).toBe(density);
    expect(density.version).toBeGreaterThan(version);
    expect(density.image.data).not.toBeNull();
    expect([...density.image.data!].some((value) => value > 0)).toBe(true);
    expect(view.sync(new World().smoke, 0.5)).toBe(true);
    expect(smokeUniforms.uSmokeActive.value).toBe(0);
    view.dispose();
    traverse.mockRestore();
  });
});
