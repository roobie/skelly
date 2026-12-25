import { describe, expect, it } from 'vitest';
import { baseRegistry as cloneBaseRegistry } from './baseRegistry.ts';
import {
  baseSupport,
  buildSharedGunFixtureData,
  measureConditionalPrimaryBasePartitionAttribution,
  measurePrimaryExcludedPartitionAttribution,
  measureSecondLayerExcludedPartitionAttribution,
  measureTwoLayerSharedComponentDirectRefinement,
} from './fixtures/reversibleFamilyFixtures.ts';

const baseRegistry = cloneBaseRegistry();

describe('conservation partition work estimation and direct refinement', () => {
  it('excludes skipped primary classes when estimating shared partition work', () => {
    const result = measurePrimaryExcludedPartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r26_f2_p', 1, 1000),
    });

    // Exact placers cost (~4.01M entries) is cheaper than sourceB (4,100 recipes ~4.11M); excluding skipped primary
    // classes keeps all 3,984 extra groups inside partition budget so both orderings blame sourceB first, not placers.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r26_f2-b.json', 'fixture_r26_f2-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('excludes duplicate second-layer classes when estimating shared partition work', () => {
    const result = measureSecondLayerExcludedPartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r27_f1_p', 1, 1000),
    });

    // Exact placers cost (~2.01M entries) is cheaper than sourceB (2,100 recipes ~2.10M); excluding H's duplicated
    // second-layer classes keeps all 1,996 extra groups inside partition+winner budgets so both orderings blame sourceB.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r27_f1-b.json', 'fixture_r27_f1-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('defers non-representative primary base overlap charges when extra stamping adds no uncovered classes', () => {
    const result = measureConditionalPrimaryBasePartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r28_f1_p', 1, 1000),
    });

    // Exact placers cost (~2.71M entries) is cheaper than sourceB (2,800 recipes ~2.81M); deferring non-rep primary
    // base overlap checks until stamping finds uncovered classes keeps all 2,700 triples in partition budget.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r28_f1-b.json', 'fixture_r28_f1-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('does not charge unexecuted delta-base scans when a conditional primary overlap scan is skipped', () => {
    const result = measureConditionalPrimaryBasePartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r29_f1_p', 1, 1000),
      prefix: 'fixture_r29_f1',
      budgetDrainSmallGroupCount: 1040,
      debrisItemCount: 3599,
      competitorRecipeCount: 3850,
    });

    // After 1,040 uncovered 1-att shard groups, remaining partition budget cannot afford both the debris triple's
    // 1,000-key primary overlap scan and its 3,599-item debris delta scan; skipping without charging the unexecuted
    // delta scan preserves enough budget for the 2,700 P/H triples so both source orderings blame sourceB first.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r29_f1-b.json', 'fixture_r29_f1-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('avoids re-enumerating a shared heavy component across two extra delta layers during direct refinement', () => {
    const heavyGuns = buildSharedGunFixtureData(baseRegistry, 'fixture_r26_f4_h', 1, 1000);
    const primaryGuns = buildSharedGunFixtureData(baseRegistry, 'fixture_r26_f4_q', 3, 1000);
    const run2 = measureTwoLayerSharedComponentDirectRefinement({
      baseSupportSource: baseSupport,
      heavyGuns,
      primaryGuns,
      tripleCount: 2,
    });
    const run12 = measureTwoLayerSharedComponentDirectRefinement({
      baseSupportSource: baseSupport,
      heavyGuns,
      primaryGuns,
      tripleCount: 12,
    });

    for (const run of [run2, run12]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]).toEqual(
        expect.objectContaining({
          source: `${run.prefix}-a.json`,
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
      expect(run.hMapKeysCalls).toBeGreaterThanOrEqual(run.tripleCount * 3);
    }
    // Per additional triple (10 delta): 1 chunk resolution ([H,A_i]) + 1 extra-comp visit + 1 union build = 30
    // (re-enumerating H in layer 2 during direct refinement would add 20 extra visits -> 50).
    expect(run12.hMapKeysCalls - run2.hMapKeysCalls).toBe(30);
  });
});
