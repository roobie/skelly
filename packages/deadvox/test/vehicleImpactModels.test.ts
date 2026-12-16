import { beforeAll, describe, expect, it } from 'vitest';
import type { ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import { replayCell } from '../src/debug/driveSpike/contactReplay.ts';
import { firstDivergence } from '../src/feasibility/trace.ts';
import { loadRapier, replayApi } from './impactBenchSupport.ts';

/**
 * The impact layer in the drive spike's contact models. The arcade and the raycast model are the ones the game can
 * ship; the jointed model has no impact layer and is left out.
 */

beforeAll(loadRapier);

const MODELS: readonly ContactModelName[] = ['arcade', 'raycast'];
const SURFACE = 'voxels';

describe.each(MODELS)('%s model', (contact) => {
  it('keeps handling bit-identical with the layer and the running gear in the world, when nobody is near', () => {
    for (const scenario of ['four-wheel throttle', 'four-wheel brake handbrake reverse']) {
      const without = replayCell({ api: replayApi, contact, surface: SURFACE }, scenario);
      const layered = replayCell({ api: replayApi, contact, surface: SURFACE, impactLayer: true }, scenario);
      expect(firstDivergence(without.trace, layered.trace), scenario).toBeUndefined();
    }
  });

  it('strikes a person standing in the way and repeats its replay exactly', () => {
    const cell = { api: replayApi, contact, surface: SURFACE } as const;
    const first = replayCell(cell, 'four-wheel throttle into a person');
    expect(first.strikes).toBeGreaterThan(0);
    expect(firstDivergence(first.trace, replayCell(cell, 'four-wheel throttle into a person').trace)).toBeUndefined();
  });
});

describe.each(MODELS)('%s model running gear', (contact) => {
  const cell = { api: replayApi, contact, surface: SURFACE } as const;

  it.each([
    ['a wheel', 'four-wheel throttle into a crawler in a wheel path'],
    ['a track', 'tracked throttle into a crawler in a track path'],
  ])('strikes a crawler under the hull with %s alone and repeats its replay exactly', (_gear, scenario) => {
    const first = replayCell(cell, scenario);
    expect(first.strikes).toBeGreaterThan(0);
    expect(first.struckFittings).not.toContain('hull');
    expect(firstDivergence(first.trace, replayCell(cell, scenario).trace)).toBeUndefined();
  });
});
