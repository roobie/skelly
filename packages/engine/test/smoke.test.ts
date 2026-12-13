import { safeParse } from 'valibot';
import { describe, expect, it, vi } from 'vitest';
import { CanonicalTerrain } from '../src/core/canonicalTerrain.ts';
import { buildRegistry } from '../src/core/content.ts';
import { CHUNK, type Vec3 } from '../src/core/coords.ts';
import { FireTuningSchema } from '../src/core/schema/blocks.ts';
import { type SavedSmoke, Smoke, type SmokeTuning } from '../src/core/smoke.ts';
import { createTerrainEvaluator } from '../src/core/terrainEvaluator.ts';
import { World } from '../src/core/world.ts';

const tuning: SmokeTuning = {
  grainBlocks: 1,
  stepGameSeconds: 0.25,
  emissionPerGameSecond: 2,
  riseFraction: 0.21,
  diffusionFraction: 0.04,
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

const sealRoom = (f: ReturnType<typeof fixture>): void => {
  for (let x = 0; x <= 4; x++) {
    for (let z = 0; z <= 4; z++) {
      f.block(x, 1, z);
      f.block(x, 7, z);
      if (x === 0 || x === 4 || z === 0 || z === 4) {
        for (let y = 2; y < 7; y++) {
          f.block(x, y, z);
        }
      }
    }
  }
};

describe('shared smoke flux', () => {
  it('measures transport only on request without changing its saved result or leaving terrain hooks installed', () => {
    const plain = fixture();
    const measured = fixture();
    const entries = [{ cell: [2, 4, 2] as Vec3, density: 5 }];
    plain.smoke.restoreState(saved(entries), plain.config);
    measured.smoke.restoreState(saved(entries), measured.config);
    const clock = vi.spyOn(performance, 'now');
    plain.advance();
    expect(clock).not.toHaveBeenCalled();
    const rows: Parameters<NonNullable<Smoke['onStep']>>[0][] = [];
    const read = vi.fn();
    measured.terrain.onRead = read;
    measured.smoke.onStep = rows.push.bind(rows);
    measured.smoke.readRealMs = () => performance.now();
    measured.advance();
    expect(measured.smoke.snapshotState()).toEqual(plain.smoke.snapshotState());
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.visitedCells).toBeGreaterThan(0);
    expect(row.positiveFaces).toBeGreaterThan(0);
    expect(row.allocatedColumns).toBeGreaterThan(0);
    expect(row.allocatedBytes).toBeGreaterThan(0);
    expect(row.peakBufferBytes).toBeGreaterThanOrEqual(row.bufferBytes);
    expect(row.totalAmount).toBeCloseTo(total(measured.smoke));
    expect(row.terrainReads).toBeGreaterThan(0);
    expect(read).toHaveBeenCalled();
    expect(measured.terrain.onRead).toBe(read);
    expect(measured.terrain.onGenerateColumn).toBeUndefined();
    clock.mockRestore();
  });
  it('defers terrain reads for residual smoke until transport but observes edits before it moves', () => {
    const f = fixture();
    const cell: Vec3 = [2, 4, 2];
    f.smoke.restoreState(saved([{ cell, density: 1 }]), f.config);
    const read = vi.fn();
    f.terrain.onRead = read;
    f.advance([], f.config.stepGameSeconds / 2);
    expect(read).not.toHaveBeenCalled();
    f.block(...cell);
    read.mockClear();
    f.advance([], f.config.stepGameSeconds / 2);
    expect(read).toHaveBeenCalled();
    expect(f.smoke.losses.solid).toBe(1);
    expect(f.smoke.active).toBe(false);
  });

  it('matches cold terrain structure on every step across a mid-run terrain edit', () => {
    const cached = fixture();
    const cold = fixture();
    for (const f of [cached, cold]) {
      sealRoom(f);
      f.smoke.restoreState(saved([{ cell: [2, 6, 2], density: 5 }]), f.config);
    }
    const edit = (f: ReturnType<typeof fixture>) => {
      f.block(2, 7, 2, 0);
      f.block(2, 6, 2);
      f.block(0, 4, 2, 0);
    };
    const reads = [0, 0];
    cached.terrain.onRead = () => {
      reads[0]! += 1;
    };
    cold.terrain.onRead = () => {
      reads[1]! += 1;
    };
    for (let step = 0; step < 16; step++) {
      if (step === 12) {
        expect(cached.density([2, 6, 2])).toBeGreaterThan(0);
        edit(cached);
        edit(cold);
      }
      cold.smoke.resetState(cold.smoke.snapshotState(), cold.config);
      reads.fill(0);
      cached.advance();
      cold.advance();
      expect(cached.smoke.snapshotState()).toEqual(cold.smoke.snapshotState());
      expect(cached.smoke.losses.solid).toBeCloseTo(cold.smoke.losses.solid, 12);
      expect(cached.smoke.losses.decay).toBeCloseTo(cold.smoke.losses.decay, 12);
      expect(cached.smoke.losses.cutoff).toBeCloseTo(cold.smoke.losses.cutoff, 12);
      if (step === 11) {
        expect(reads[0]).toBe(0);
        expect(reads[1]).toBeGreaterThan(0);
      }
      if (step === 12) {
        expect(cached.smoke.losses.solid).toBeGreaterThan(0);
        expect(cached.density([2, 6, 2])).toBe(0);
      }
    }
  });

  it('resets evolved smoke to a reachable partial-step save and replays the same next step', () => {
    const f = fixture();
    const source = [{ cell: [2, 4, 2] as Vec3, remainingGameSeconds: 2 }];
    f.advance(source, f.config.stepGameSeconds / 2);
    const captured = f.smoke.snapshotState();
    f.advance(source);
    const expected = f.smoke.snapshotState();
    f.smoke.resetState(captured, f.config);
    expect(f.smoke.snapshotState()).toEqual(captured);
    f.advance(source);
    expect(f.smoke.snapshotState()).toEqual(expected);
  });

  it('conserves converging current and pending donors before named losses and cuts off only after gathering', () => {
    const f = fixture({ cutoff: 0.1, riseFraction: 0, diffusionFraction: 0.08 });
    const entries = [-1, 1].map((x) => ({ cell: [x, 3, 0] as Vec3, density: 0.3 }));
    f.smoke.restoreState(saved(entries, [{ cell: [0, 3, 0], density: 0.2 }]), f.config);
    f.advance();
    expect(f.density([0, 3, 0])).toBeGreaterThan(0);
    expect(total(f.smoke) + f.smoke.losses.solid + f.smoke.losses.decay + f.smoke.losses.cutoff).toBeCloseTo(0.8, 12);
    expect([...f.smoke.samples()].every(({ density }) => Number.isFinite(density) && density > 0)).toBe(true);
    expect(f.smoke.losses.cutoff).toBeGreaterThan(0);
  });

  it.each([false, true])('recomputes converging transfers from the previous densities (sealed span: %s)', (sealed) => {
    const f = fixture({ spreadNoise: 0, decayFraction: 0, cutoff: Number.MIN_VALUE });
    const directions: Vec3[] = [
      [0, 1, 0],
      [-1, 0, 0],
      [1, 0, 0],
      [0, 0, -1],
      [0, 0, 1],
      [0, -1, 0],
    ];
    const blocked: Vec3 = [0, 8, 1];
    f.block(...blocked);
    const entries = [-1, 1].map((x) => ({ cell: [x, 8, 0] as Vec3, density: (x + 2) / 7 }));
    entries.push({ cell: [0, 8, -1], density: 5 / 7 });
    f.smoke.restoreState(saved(entries), f.config);
    const centre: Vec3 = [0, 8, 0];
    const seal = () => {
      const open = [centre, ...entries.map(({ cell }) => cell)];
      const neighbours = open.flatMap(([x, y, z]) => directions.map(([dx, dy, dz]): Vec3 => [x + dx, y + dy, z + dz]));
      const walls = neighbours.filter((cell) => !open.some((at) => at.every((v, axis) => v === cell[axis])));
      for (const cell of walls) {
        f.block(...cell);
      }
    };
    const blockedFaces = new Set([4]);
    if (sealed) {
      seal();
      blockedFaces.add(0);
      blockedFaces.add(5);
    }
    expect([...f.smoke.densityColumns()].some(({ x, z }) => x === 0 && z === 0)).toBe(false);
    const exchange = (donor: number, recipient: number, upward: boolean) =>
      f.config.diffusionFraction * Math.max(0, donor - recipient) + (upward ? f.config.riseFraction * donor : 0);
    for (let step = 0; step < 3; step++) {
      const before = f.density(centre);
      const adjacent = directions.map(([dx, dy, dz]) => f.density([dx, 8 + dy, dz]));
      let expected = before;
      for (const [face, density] of adjacent.entries()) {
        expected -= blockedFaces.has(face) ? 0 : exchange(before, density, face === 0);
      }
      for (const [face, density] of adjacent.entries()) {
        expected += exchange(density, before, face === 5);
      }
      f.advance();
      expect(f.density(centre)).toBeCloseTo(expected, 14);
      expect(f.density(centre)).toBeGreaterThan(0);
      expect(f.density(blocked)).toBe(0);
    }
  });

  it('moves at most one face per step in a corridor', () => {
    const f = fixture({ decayFraction: 0, cutoff: Number.MIN_VALUE, riseFraction: 0 });
    for (let x = 0; x <= 2; x++) {
      f.block(x, 4, 0);
      f.block(x, 2, 0);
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

  it('retains amount when all faces are sealed and spreads at the finite world top rather than losing rise', () => {
    const f = fixture({ decayFraction: 0 });
    for (const [dx, dy, dz] of [
      [0, 1, 0],
      [0, -1, 0],
      [-1, 0, 0],
      [1, 0, 0],
      [0, 0, -1],
      [0, 0, 1],
    ]) {
      f.block(dx!, 3 + dy!, dz!);
    }
    f.smoke.restoreState(saved([{ cell: [0, 3, 0], density: 1 }]), f.config);
    f.advance();
    expect(f.density([0, 3, 0])).toBe(1);
    const top = fixture({ decayFraction: 0, cutoff: Number.MIN_VALUE });
    top.smoke.restoreState(saved([{ cell: [0, CHUNK - 1, 0], density: 1 }]), top.config);
    top.advance();
    expect(top.density([1, CHUNK - 1, 0])).toBeGreaterThan(0);
    expect(total(top.smoke)).toBeCloseTo(1, 12);
  });

  it('uses the same seeded face exchange when the density gradient reverses', () => {
    const pair = () => {
      const f = fixture({ riseFraction: 0, decayFraction: 0, cutoff: Number.MIN_VALUE });
      for (const x of [0, 1]) {
        f.block(x, 2, 0);
        f.block(x, 4, 0);
        f.block(x, 3, -1);
        f.block(x, 3, 1);
      }
      f.block(-1, 3, 0);
      f.block(2, 3, 0);
      return f;
    };
    const a = pair();
    const b = pair();
    a.smoke.restoreState(saved([{ cell: [0, 3, 0], density: 2 }]), a.config);
    b.smoke.restoreState(saved([{ cell: [1, 3, 0], density: 2 }]), b.config);
    a.advance();
    b.advance();
    expect(a.density([1, 3, 0])).toBeGreaterThan(0);
    expect(a.density([1, 3, 0])).toBe(b.density([0, 3, 0]));
  });

  it.each([2, 6])('conserves %i unequal donors across symmetric noisy faces', (count) => {
    const f = fixture({ decayFraction: 0, cutoff: Number.MIN_VALUE });
    const entries = Array.from({ length: count }, (_, index) => ({
      cell: [index % 3, 3 + Math.floor(index / 3), 0] as Vec3,
      density: index + 1,
    }));
    f.smoke.restoreState(saved(entries), f.config);
    const before = total(f.smoke);
    f.advance();
    expect(total(f.smoke)).toBeCloseTo(before, 12);
    expect([...f.smoke.samples()].every(({ density }) => Number.isFinite(density) && density > 0)).toBe(true);
  });

  it('a long ceiling fire banks down after an initially clear lower layer and the closed room loses only decay', () => {
    const f = fixture({ emissionPerGameSecond: 40, sightDepth: 0.1, cutoff: Number.MIN_VALUE });
    sealRoom(f);
    f.block(2, 6, 2);
    const source = [{ cell: [2, 6, 2] as Vec3, remainingGameSeconds: 100 }];
    const depth = () => f.smoke.opticalDepth([1, 3.5, 2.5], [4, 3.5, 2.5], 1, 0.5);
    f.advance(source);
    expect(depth()).toBe(0);
    expect(f.density([1, 6, 2])).toBeGreaterThan(0);
    for (let step = 0; step < 100; step++) {
      f.advance(source);
    }
    expect(depth()).toBeGreaterThan(f.config.sightDepth);
    const before = total(f.smoke);
    f.advance();
    expect(total(f.smoke) + f.smoke.losses.decay).toBeCloseTo(before, 10);
    expect(f.smoke.losses.solid + f.smoke.losses.cutoff).toBe(0);
    expect(
      [...f.smoke.samples()].every(
        ({ cell }) => cell[0] > 0 && cell[0] < 4 && cell[2] > 0 && cell[2] < 4 && cell[1] > 1 && cell[1] < 7,
      ),
    ).toBe(true);
  });

  it('the same rule widens an open-air source while smoke also rises', () => {
    const f = fixture();
    f.smoke.restoreState(saved([{ cell: [0, 3, 0], density: 2 }]), f.config);
    f.advance();
    expect(f.density([1, 3, 0])).toBeGreaterThan(0);
    expect(f.density([0, 4, 0])).toBeGreaterThan(0);
    expect(f.density([0, 2, 0])).toBeGreaterThan(0);
  });

  it('rejects a step whose worst-case six-face diffusion and upward drift exceed its donor', () => {
    const f = fixture({ diffusionFraction: 1 });
    expect(() => f.advance()).toThrow('outflow');
    const admit = (smoke: SmokeTuning) =>
      safeParse(FireTuningSchema, { id: 'fixture', capability: 'fire', cellsPerTick: 1, smoke }).success;
    expect(admit(f.config)).toBe(false);
    expect(admit({ ...tuning, diffusionFraction: 0, verticalDiffusionFraction: 1 })).toBe(false);
    expect(admit(tuning)).toBe(true);
    expect(admit({ ...tuning, verticalDiffusionFraction: tuning.diffusionFraction })).toBe(true);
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
    for (const f of [a, b, c]) {
      f.advance([], tuning.stepGameSeconds / 2);
    }
    for (let step = 0; step < 3; step++) {
      expect(b.smoke.snapshotState()).toEqual(a.smoke.snapshotState());
      expect(c.smoke.snapshotState()).toEqual(a.smoke.snapshotState());
      for (const f of [a, b, c]) {
        f.advance();
      }
    }
    const sides = [...a.smoke.samples()].filter(({ cell }) => cell[1] === 3).map(({ density }) => density);
    expect(Math.max(...sides)).toBeGreaterThan(Math.min(...sides));
  });

  it('invalidates an edited boundary column, opens a roof on the next step and explicitly removes newly enclosed amount', () => {
    const f = fixture({ diffusionFraction: 0, decayFraction: 0 });
    const x = CHUNK;
    f.block(x, 4, 0);
    f.smoke.restoreState(saved([{ cell: [x, 3, 0], density: 1 }]), f.config);
    f.advance();
    const read = vi.spyOn(f.terrain, 'getBlock');
    f.advance();
    expect(read.mock.calls.every(([cx, , cz]) => cx !== x || cz !== 0)).toBe(true);
    const { version } = f.smoke;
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
