import { describe, expect, it } from 'vitest';
import { baseRegistry as cloneBaseRegistry } from './baseRegistry.ts';
import {
  baseSupport,
  buildBitmaskGunFixtureData,
  buildSharedGunFixtureData,
  measureCyclicHighOverlapBlueprints,
  measureDenseAlternatingPrimaryBitsets,
  measureDeterministicPrewarmOrder,
  measureHeavyDebrisSharedBlueprint,
  measureLongModelIdBlueprintSignatures,
  measureSharedBlueprintDeltaCacheKeys,
  measureSparsePrimaryBitsetAllocation,
  pickCombinations,
} from './fixtures/reversibleFamilyFixtures.ts';

const baseRegistry = cloneBaseRegistry();

describe('conservation blueprint delta caching and prewarm order', () => {
  it('caches shared blueprint component deltas instead of copying them per entity when debris is primary', () => {
    const runCase = (
      size: number,
      overlapWithBlueprint: boolean,
      windowShardMode: 'none' | 'subset' | 'novel' = 'none',
    ) =>
      measureHeavyDebrisSharedBlueprint({
        baseSupportSource: baseSupport,
        debrisGuns: buildSharedGunFixtureData(baseRegistry, 'fixture_r23_f2_deb', 4, Math.floor(size / 4) + 1),
        size,
        overlapWithBlueprint,
        windowShardMode,
      });
    const runDisjoint256 = runCase(256, false);
    const runDisjoint512 = runCase(512, false);
    const runOverlap256 = runCase(256, true);
    const runOverlap512 = runCase(512, true);
    const runWindowSubsetDisjoint256 = runCase(256, false, 'subset');
    const runWindowSubsetDisjoint512 = runCase(512, false, 'subset');
    const runWindowSubsetOverlap512 = runCase(512, true, 'subset');
    const runWindowNovel512 = runCase(512, false, 'novel');

    for (const run of [
      runDisjoint256,
      runDisjoint512,
      runOverlap256,
      runOverlap512,
      runWindowSubsetDisjoint256,
      runWindowSubsetDisjoint512,
      runWindowSubsetOverlap512,
      runWindowNovel512,
    ]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      expect(run.deltaCacheSets).toBeGreaterThanOrEqual(1);
      // Proves the component-ref spy observes per-model interning once per model while zero string-keyed copies occur.
      expect(run.modelCompInternSets).toBe(run.size);
      expect(run.bpCompMapSets).toBe(0);
    }
  });

  it('interns compact delta cache keys instead of retaining quadratic-length component signatures', () => {
    const runIdentical256 = measureSharedBlueprintDeltaCacheKeys({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r24_f1_id', 1, 129),
      size: 256,
      distinctDebris: false,
    });
    const runIdentical512 = measureSharedBlueprintDeltaCacheKeys({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r24_f1_id', 1, 129),
      size: 512,
      distinctDebris: false,
    });
    const runDistinct512 = measureSharedBlueprintDeltaCacheKeys({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r24_f1_dist', 1, 129),
      size: 512,
      distinctDebris: true,
    });

    for (const run of [runIdentical256, runIdentical512, runDistinct512]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      expect(run.distinctDeltaCacheKeys).toBeGreaterThanOrEqual(1);
    }
    // Identical single-gun debris collapses to one compact integer-pair key rather than N × 14 KB full signatures.
    expect(runIdentical256.distinctDeltaCacheKeys).toBe(1);
    expect(runIdentical512.distinctDeltaCacheKeys).toBe(1);
    expect(runIdentical512.deltaCacheKeyChars).toBeLessThan(4000);
    // Even with N distinct single-gun debris chunks, compact keys stay O(N) chars instead of 7M+ chars.
    expect(runDistinct512.distinctDeltaCacheKeys).toBe(512);
    expect(runDistinct512.deltaCacheKeyChars).toBeLessThan(10_000);
    expect(runIdentical512.longSigMapKeyChars).toBeLessThan(200_000);
    expect(runIdentical512.longSigMapKeyChars).toBeLessThan(runIdentical256.longSigMapKeyChars * 2.5);
  });

  it('uses sparse partition stamps for one-off and sparse primaries without quadratic bitset allocation', () => {
    const runOneOff256 = measureSparsePrimaryBitsetAllocation({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r24_f3_one', 1, 129),
      size: 256,
      copiesPerBlueprint: 1,
    });
    const runOneOff512 = measureSparsePrimaryBitsetAllocation({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r24_f3_one', 1, 129),
      size: 512,
      copiesPerBlueprint: 1,
    });
    const runReusedSparse512 = measureSparsePrimaryBitsetAllocation({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r24_f3_two', 1, 129),
      size: 512,
      copiesPerBlueprint: 2,
    });
    const runReusedDense = measureDenseAlternatingPrimaryBitsets({
      baseSupportSource: baseSupport,
      guns: buildBitmaskGunFixtureData(baseRegistry, 'fixture_r24_f3_dense', {
        modelCount: 58,
        attachmentCount: 1000,
        bitmaskStart: 36,
        bitmaskBits: 10,
      }),
      combos: pickCombinations(
        Array.from({ length: 12 }, (_m, i) => 46 + i),
        6,
        360,
      ),
    });

    for (const run of [runOneOff256, runOneOff512, runReusedSparse512]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      // Confirms the component partition actually built and ran across all size classes.
      expect(run.maxPartitionStampLen).toBeGreaterThanOrEqual(run.size);
      // One-off and 2-class sparse primaries stay on sparse Int32Array stamps (0 Uint32Array bitsets).
      expect(run.uint32AllocCount).toBe(0);
      expect(run.uint32AllocWords).toBe(0);
    }
    // Genuinely reused dense primaries (alternating activations across two dense blueprints) still promote once each.
    expect(runReusedDense.built.issues.length).toBeGreaterThanOrEqual(1);
    expect(runReusedDense.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
    expect(runReusedDense.uint32AllocCount).toBe(2);
  });

  it('interns component identities before building canonical blueprint signatures with long model ids', () => {
    const run256 = measureLongModelIdBlueprintSignatures({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r25_f1_256', 1, 129),
      blueprintCount: 256,
      longModelIdLen: 2048,
    });
    const run512 = measureLongModelIdBlueprintSignatures({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r25_f1_512', 1, 129),
      blueprintCount: 512,
      longModelIdLen: 4096,
    });

    for (const run of [run256, run512]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      // Confirms all distinct blueprint signatures were interned into compact integer-list keys.
      expect(run.internedSigCount).toBeGreaterThanOrEqual(run.blueprintCount);
      expect(run.internedSigChars).toBeLessThan(run.blueprintCount * 20);
      // Zero composite map keys ever embed the long model id.
      expect(run.longModelCompSigKeys).toBe(0);
    }
    // Without per-component interning, copying a 4096-char model id across 512 signatures wrote 4M+ chars (4x).
    expect(run512.longModelKeyChars).toBeLessThan(150_000);
    expect(run512.longModelKeyChars).toBeLessThan(run256.longModelKeyChars * 2.5);
  });

  it('avoids copying or rebuilding high-overlap blueprint differences under cyclic access', () => {
    const guns = buildSharedGunFixtureData(baseRegistry, 'fixture_r25_f2_heavy', 1, 1000);
    const run10Cycles = measureCyclicHighOverlapBlueprints({
      baseSupportSource: baseSupport,
      heavyGuns: guns,
      blueprintCount: 70,
      poolSize: 1000,
      cycles: 10,
    });
    const run20Cycles = measureCyclicHighOverlapBlueprints({
      baseSupportSource: baseSupport,
      heavyGuns: guns,
      blueprintCount: 70,
      poolSize: 1000,
      cycles: 20,
    });

    for (const run of [run10Cycles, run20Cycles]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      expect(run.distinctDeltaCacheKeys).toBe(70);
      // Each pool model is interned once; zero-copy delta layers never allocate per-entity string-keyed component maps.
      expect(run.modelCompInternSets).toBe(1000);
      expect(run.bpCompMapSets).toBe(0);
      expect(run.heavyOverlapSetHas).toBeGreaterThanOrEqual(70);
    }
    // Cyclic access past the old 65-entry ref-weighted LRU stays cached without per-cycle overlap rescans.
    expect(run20Cycles.heavyOverlapSetHas).toBeLessThanOrEqual(run10Cycles.heavyOverlapSetHas + 70);
    expect(run20Cycles.heavyOverlapSetHas).toBeLessThan(500);
  });

  it('orders fitted prewarming deterministically across reversed source orders', () => {
    const result = measureDeterministicPrewarmOrder({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData(baseRegistry, 'fixture_r26_f3', 67, 1000),
    });

    expect(result.ab.issues.length).toBeGreaterThanOrEqual(1);
    expect(result.ba.issues.length).toBeGreaterThanOrEqual(1);
    // Index [0] is admission's modelFitted map, [1] is diagnostic prewarming's fresh FittedItemIndex map.
    expect(result.modelFittedMapsAB.length).toBeGreaterThanOrEqual(2);
    expect(result.modelFittedMapsBA.length).toBeGreaterThanOrEqual(2);
    expect(result.modelFittedMapsAB[1]!.length).toBe(67);
    expect(result.modelFittedMapsBA[1]).toEqual(result.modelFittedMapsAB[1]);
  });
});
