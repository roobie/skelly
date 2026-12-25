import { describe, expect, it } from 'vitest';
import { baseRegistry as cloneBaseRegistry } from './baseRegistry.ts';
import {
  baseSupport,
  buildSharedGunFixtureData,
  prepareDirectUnionCacheAfterOverlapExhaustion,
} from './fixtures/reversibleFamilyFixtures.ts';

const baseRegistry = cloneBaseRegistry();

describe('conservation direct component-union cache isolation', () => {
  const prepared = prepareDirectUnionCacheAfterOverlapExhaustion({
    baseSupportSource: baseSupport,
    heavyGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r26_f1_heavy', 1, 1000),
    pGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r26_f1_p', 1, 500),
    qGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r26_f1_q', 1, 550),
  });

  it.each(['ab', 'ba'] as const)(
    'does not poison shared component-union caches when delta overlap budget exhausts before direct refinement (%s)',
    (order) => {
      const built = prepared.run(order);
      // Both source orderings must blame sourceA first (higher exact entry count once unpoisoned p_att items are
      // counted) instead of undercounting sourceA via a stale union cache entry and wrongly blaming sourceB first.
      expect(built.issues.length).toBeGreaterThanOrEqual(2);
      expect(built.issues[0]).toEqual(
        expect.objectContaining({
          source: 'fixture_r26_f1-a.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
      expect(built.issues[1]).toEqual(
        expect.objectContaining({
          source: 'fixture_r26_f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
    },
  );
});
