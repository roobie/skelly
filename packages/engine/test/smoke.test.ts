import { describe, expect, it, vi } from 'vitest';
import { CanonicalTerrain } from '../src/core/canonicalTerrain.ts';
import { buildRegistry } from '../src/core/content.ts';
import { CHUNK, type Vec3 } from '../src/core/coords.ts';
import { type SavedSmoke, Smoke, type SmokeTuning } from '../src/core/smoke.ts';
import { createTerrainEvaluator } from '../src/core/terrainEvaluator.ts';
import { World } from '../src/core/world.ts';

const tuning: SmokeTuning = {
  grainBlocks: 1,
  stepGameSeconds: 0.25,
  emissionPerGameSecond: 2,
  riseFraction: 0.21,
  risingShare: 0.17,
  blockedShare: 0.8,
  spreadNoise: 0.7,
  decayFraction: 0.037,
  cutoff: 0.0001,
  sightDepth: 3,
};
const saved = (entries: SavedSmoke['entries'], pending: SavedSmoke['pending'] = []): SavedSmoke => ({
  noiseSeed: 17,
  transportPhase: 0,
  remainderGameSeconds: 0,
  entries,
  pending,
});
const fixture = (settings: Partial<SmokeTuning> = {}) => {
  const world = new World();
  const { registry } = buildRegistry([]);
  const wall = registry.blocks.length;
  registry.blocks.push({ id: 'fixture_wall', name: 'Wall', material: 'fixture', solid: true, color: '#555555' });
  const terrain = new CanonicalTerrain(
    world,
    createTerrainEvaluator({
      seed: 7,
      scale: { blockSize: 0.5, minCy: 0, maxCy: 0 },
      blocks: { grass: wall, dirt: wall, rock: wall, sand: wall, water: wall },
      shape: {
        minHeightMetres: 0,
        maxHeightMetres: 0,
        beachBelowMetres: 0,
        dirtDepthMetres: 1,
        featureSizeMetres: 1,
        octaves: 1,
      },
      site: { kind: 'natural' },
      structures: [],
    }),
  );
  const smoke = new Smoke();
  const config = { ...tuning, ...settings };
  const advance = (
    sources: { cell: Vec3; remainingGameSeconds: number }[] = [],
    elapsedGameSeconds = config.stepGameSeconds,
  ) => smoke.advance({ terrain, registry, tuning: config, elapsedGameSeconds, sources });
  const block = (x: number, y: number, z: number, id = wall) => {
    terrain.ensureCell(x, y, z);
    world.setBlock(x, y, z, id);
  };
  const density = (cell: Vec3) =>
    [...smoke.samples()].find((sample) => sample.cell.every((v, axis) => v === cell[axis]))?.density ?? 0;
  return { world, registry, terrain, smoke, config, advance, wall, block, density };
};
const total = (smoke: Smoke) => [...smoke.samples()].reduce((sum, sample) => sum + sample.density, 0);

describe('shared smoke flux', () => {
  it('conserves converging current and pending donors before named losses and cuts off only after gathering', () => {
    const f = fixture({ cutoff: 0.1, riseFraction: 0, risingShare: 1 });
    const entries = [-1, 1].map((x) => ({ cell: [x, 3, 0] as Vec3, density: 0.3 }));
    f.smoke.restoreState(saved(entries, [{ cell: [0, 3, 0], density: 0.2 }]), f.config);
    f.advance();
    expect(f.density([0, 3, 0])).toBeGreaterThan(0);
    expect(total(f.smoke) + f.smoke.losses.solid + f.smoke.losses.decay + f.smoke.losses.cutoff).toBeCloseTo(0.8, 12);
    expect([...f.smoke.samples()].every(({ density }) => Number.isFinite(density) && density > 0)).toBe(true);
    expect(f.smoke.losses.cutoff).toBeGreaterThan(0);
  });

  it('moves at most one face per step in a corridor and never sinks an overhead layer', () => {
    const f = fixture({ decayFraction: 0, cutoff: Number.MIN_VALUE, riseFraction: 0, risingShare: 0.5 });
    for (let x = 0; x <= 2; x++) {
      f.block(x, 4, 0);
      f.block(x, 3, -1);
      f.block(x, 3, 1);
    }
    f.block(-1, 3, 0);
    f.block(3, 3, 0);
    f.smoke.restoreState(saved([{ cell: [0, 3, 0], density: 1 }]), f.config);
    f.advance();
    expect(f.density([1, 3, 0])).toBeGreaterThan(0);
    expect(f.density([2, 3, 0])).toBe(0);
    expect([...f.smoke.samples()].every(({ cell }) => cell[1] === 3)).toBe(true);
    f.advance();
    expect(f.density([2, 3, 0])).toBeGreaterThan(0);
    expect(total(f.smoke)).toBeCloseTo(1, 12);
  });

  it('redirects denied rise sideways and retains the unredirected budget, including at the world top', () => {
    const run = (blockedShare: number, y = 3) => {
      const f = fixture({ blockedShare, decayFraction: 0, cutoff: Number.MIN_VALUE });
      if (y + 1 < CHUNK) f.block(0, y + 1, 0);
      f.smoke.restoreState(saved([{ cell: [0, y, 0], density: 1 }]), f.config);
      f.advance();
      return { side: total(f.smoke) - f.density([0, y, 0]), retained: f.density([0, y, 0]), f };
    };
    const baseline = run(0);
    const redirected = run(1);
    const top = run(1, CHUNK - 1);
    expect(redirected.side).toBeGreaterThan(baseline.side);
    expect(redirected.retained).toBeLessThan(baseline.retained);
    expect(total(redirected.f.smoke)).toBeCloseTo(1, 12);
    expect(top.side).toBeCloseTo(redirected.side, 12);
    const f = fixture({ decayFraction: 0 });
    for (const [dx, dy, dz] of [
      [0, 1, 0],
      [-1, 0, 0],
      [1, 0, 0],
      [0, 0, -1],
      [0, 0, 1],
    ])
      f.block(dx!, 3 + dy!, dz!);
    f.smoke.restoreState(saved([{ cell: [0, 3, 0], density: 1 }]), f.config);
    f.advance();
    expect(f.density([0, 3, 0])).toBe(1);
  });

  it('is independent of source and column insertion order and continues a partial-step save with its noise phase', () => {
    const a = fixture();
    const b = fixture();
    const entries: SavedSmoke['entries'] = [
      { cell: [1, 3, 1], density: 2 },
      { cell: [2, 3, 1], density: 1 },
    ];
    a.smoke.restoreState(saved(entries), tuning);
    b.smoke.restoreState(saved([...entries].reverse()), tuning);
    const sources = [
      { cell: [1, 1, 1] as Vec3, remainingGameSeconds: 0.1 },
      { cell: [2, 1, 1] as Vec3, remainingGameSeconds: 0.2 },
    ];
    a.advance(sources, tuning.stepGameSeconds / 2);
    b.advance([...sources].reverse(), tuning.stepGameSeconds / 2);
    expect(a.smoke.snapshotState()).toEqual(b.smoke.snapshotState());
    const c = fixture();
    c.smoke.restoreState(a.smoke.snapshotState(), tuning);
    for (const f of [a, b, c]) f.advance([], tuning.stepGameSeconds / 2);
    for (let step = 0; step < 3; step++) {
      expect(b.smoke.snapshotState()).toEqual(a.smoke.snapshotState());
      expect(c.smoke.snapshotState()).toEqual(a.smoke.snapshotState());
      for (const f of [a, b, c]) f.advance();
    }
    const sides = [...a.smoke.samples()].filter(({ cell }) => cell[1] === 3).map(({ density }) => density);
    expect(Math.max(...sides)).toBeGreaterThan(Math.min(...sides));
  });

  it('invalidates an edited boundary column, opens a roof on the next step and explicitly removes newly enclosed amount', () => {
    const f = fixture({ risingShare: 0, blockedShare: 0, decayFraction: 0 });
    const x = CHUNK;
    f.block(x, 4, 0);
    f.smoke.restoreState(saved([{ cell: [x, 3, 0], density: 1 }]), f.config);
    f.advance();
    const read = vi.spyOn(f.terrain, 'getBlock');
    f.advance();
    expect(read).not.toHaveBeenCalled();
    const version = f.smoke.version;
    f.block(x, 4, 0, 0);
    expect(f.smoke.version).toBe(version);
    expect(f.density([x, 4, 0])).toBe(0);
    f.advance();
    expect(f.density([x, 4, 0])).toBeGreaterThan(0);
    const enclosed = f.density([x, 3, 0]);
    f.block(x, 3, 0);
    f.advance();
    expect(f.smoke.losses.solid).toBeCloseTo(enclosed, 12);
    expect(f.density([x, 3, 0])).toBe(0);
  });

  it('does not allocate solid probes, grows recipients across a boundary and prunes drained columns', () => {
    const f = fixture({ decayFraction: 1 });
    f.block(CHUNK, 3, 0);
    f.smoke.restoreState(saved([{ cell: [CHUNK - 1, 3, 0], density: 1 }]), f.config);
    f.advance();
    expect([...f.smoke.densityColumns()]).toEqual([]);
    const empty = f.smoke.snapshotState();
    f.advance();
    expect(f.smoke.snapshotState().transportPhase).not.toBe(empty.transportPhase);
    expect(f.smoke.active).toBe(false);
    const g = fixture({ decayFraction: 0 });
    g.smoke.restoreState(saved([{ cell: [CHUNK - 1, 3, 0], density: 1 }]), g.config);
    g.advance();
    expect(g.density([CHUNK, 3, 0])).toBeGreaterThan(0);
  });

  it('rejects invalid noise state, duplicate samples and out-of-height samples', () => {
    const f = fixture();
    expect(() => f.smoke.restoreState({ ...saved([]), transportPhase: -1 }, tuning)).toThrow('noise');
    const g = fixture();
    expect(() =>
      g.smoke.restoreState(
        saved([
          { cell: [0, 3, 0], density: 1 },
          { cell: [0, 3, 0], density: 1 },
        ]),
        tuning,
      ),
    ).toThrow('Duplicate');
    const h = fixture();
    h.smoke.restoreState(saved([{ cell: [0, CHUNK, 0], density: 1 }]), tuning);
    expect(() => h.advance()).toThrow('height');
  });
});
