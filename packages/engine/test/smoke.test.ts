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
  decayFraction: 0.037,
  cutoff: 0.0001,
  sightDepth: 3,
};

const fixture = () => {
  const world = new World();
  const { registry } = buildRegistry([]);
  const wall = registry.blocks.length;
  registry.blocks.push({
    id: 'fixture_wall',
    name: 'Fixture wall',
    material: 'fixture',
    solid: true,
    color: '#555555',
  });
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
  const advance = (
    sources: { cell: Vec3; remainingGameSeconds: number }[] = [],
    elapsedGameSeconds = tuning.stepGameSeconds,
  ) => smoke.advance({ terrain, registry, tuning, elapsedGameSeconds, sources });
  return { world, registry, terrain, smoke, wall, advance };
};

const byCell = (a: SavedSmoke['entries'][number], b: SavedSmoke['entries'][number]) =>
  a.cell[0] - b.cell[0] || a.cell[1] - b.cell[1] || a.cell[2] - b.cell[2];

/** Independent prototype step: the optional sort is the removed operation, not a runtime quality switch. */
const referenceStep = (state: Readonly<SavedSmoke>, sorted: boolean, solid: (cell: Vec3) => boolean): SavedSmoke => {
  const entries = new Map(state.entries.map((sample) => [sample.cell.join(','), structuredClone(sample)]));
  const next = new Map<string, SavedSmoke['entries'][number]>();
  const add = (target: typeof next, cell: Vec3, density: number) => {
    if (density <= 0) {
      return;
    }
    const key = cell.join(',');
    const prior = target.get(key);
    if (prior) {
      prior.density += density;
    } else {
      target.set(key, { cell, density });
    }
  };
  const pending = [...state.pending];
  for (const { cell, density } of sorted ? pending.sort(byCell) : pending.reverse()) {
    add(entries, cell, density);
  }
  const samples = [...entries.values()];
  for (const { cell, density } of sorted ? samples.sort(byCell) : samples.reverse()) {
    if (solid(cell)) {
      continue;
    }
    const remaining = density * (1 - tuning.decayFraction);
    const above: Vec3 = [cell[0], cell[1] + 1, cell[2]];
    const rising = solid(above) ? 0 : remaining * tuning.riseFraction;
    add(next, cell, remaining - rising);
    add(next, above, rising);
  }
  return {
    remainderGameSeconds: 0,
    pending: [],
    entries: [...next.values()].filter(({ density }) => density >= tuning.cutoff).sort(byCell),
  };
};

const densityBytes = (state: Readonly<SavedSmoke>) =>
  new Uint8Array(new Float64Array(state.entries.map(({ density }) => density)).buffer);

describe('smoke column storage', () => {
  it('matches sorted and reverse-order prototype field bytes for overlapping sources and restored column orders', () => {
    const a = fixture();
    const b = fixture();
    const initial: SavedSmoke = {
      remainderGameSeconds: 0,
      pending: [],
      entries: [
        { cell: [2, 3, 1], density: 0.7 },
        { cell: [1, 3, 1], density: 2.1 },
        { cell: [1, 2, 1], density: 0.03 },
        { cell: [-1, 2, 1], density: 0.0003 },
      ],
    };
    a.smoke.restoreState(initial, tuning);
    b.smoke.restoreState({ ...initial, entries: [...initial.entries].reverse() }, tuning);
    const sources = [
      { cell: [1, 1, 1] as Vec3, remainingGameSeconds: 0.0001 },
      { cell: [3, 1, 1] as Vec3, remainingGameSeconds: 0.1 },
      { cell: [2, 1, 0] as Vec3, remainingGameSeconds: 1 },
      { cell: [2, 1, 2] as Vec3, remainingGameSeconds: 0.03 },
      { cell: [2, 0, 1] as Vec3, remainingGameSeconds: 1 },
    ];
    a.advance(sources, tuning.stepGameSeconds / 2);
    b.advance([...sources].reverse(), tuning.stepGameSeconds / 2);
    const emitted = a.smoke.snapshotState();
    expect(emitted.pending.length).toBeGreaterThan(sources.length);
    expect(b.smoke.snapshotState()).toEqual(emitted);
    const solid = (cell: Vec3) =>
      cell[1] < 0 || cell[1] >= CHUNK || a.registry.blocks[a.terrain.getBlock(...cell)]!.solid;
    let sorted = referenceStep(emitted, true, solid);
    let unsorted = referenceStep(emitted, false, solid);
    a.advance([], tuning.stepGameSeconds / 2);
    b.advance([], tuning.stepGameSeconds / 2);
    for (let step = 0; step < 8; step++) {
      expect(sorted.entries.length).toBeGreaterThan(0);
      expect(unsorted).toEqual(sorted);
      expect(densityBytes(unsorted)).toEqual(densityBytes(sorted));
      expect(a.smoke.snapshotState()).toEqual(sorted);
      expect(densityBytes(a.smoke.snapshotState())).toEqual(densityBytes(sorted));
      expect(b.smoke.snapshotState()).toEqual(sorted);
      sorted = referenceStep(sorted, true, solid);
      unsorted = referenceStep(unsorted, false, solid);
      a.advance();
      b.advance();
    }
  });

  it('reuses ceiling spans until edits, then refreshes only the affected chunk columns and respects multiple floors', () => {
    const f = fixture();
    const left: Vec3 = [-1, 2, 1];
    const right: Vec3 = [CHUNK + 1, 2, 1];
    f.terrain.ensureCell(...left);
    f.terrain.ensureCell(...right);
    f.world.setBlock(left[0], 8, left[2], f.wall);
    f.smoke.restoreState(
      {
        remainderGameSeconds: 0,
        pending: [],
        entries: [
          { cell: left, density: 2 },
          { cell: right, density: 2 },
          { cell: [left[0], 7, left[2]], density: 2 },
        ],
      },
      tuning,
    );
    const read = vi.spyOn(f.terrain, 'getBlock');
    f.advance();
    expect(read).toHaveBeenCalled();
    read.mockClear();
    f.advance();
    expect(read).not.toHaveBeenCalled();
    f.world.setBlock(left[0], 3, left[2], f.wall);
    f.advance();
    expect(read).toHaveBeenCalled();
    expect(read.mock.calls.every(([x, , z]) => x === left[0] && z === left[2])).toBe(true);
    for (let step = 0; step < 3; step++) {
      f.advance();
    }
    const samples = [...f.smoke.samples()].filter(({ cell }) => cell[0] === left[0]);
    expect(samples.some(({ cell }) => cell[1] === left[1])).toBe(true);
    expect(samples.some(({ cell }) => cell[1] === 7)).toBe(true);
    expect(samples.filter(({ cell }) => cell[1] >= 8 || cell[1] === 3)).toEqual([]);
    read.mockClear();
    f.world.setBlock(left[0], 3, left[2], 0);
    f.advance();
    expect(read).toHaveBeenCalled();
    expect([...f.smoke.samples()].some(({ cell }) => cell[0] === left[0] && cell[1] === 3)).toBe(true);
    read.mockRestore();
  });
});
