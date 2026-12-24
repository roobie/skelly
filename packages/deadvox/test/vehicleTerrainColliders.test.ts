import { readFileSync } from 'node:fs';
import { compareCodeUnits } from '@skelly/engine/packs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, Ray, rapierWasmUrl, World } from '../src/core/rapier.ts';
import {
  TerrainColliders,
  type TerrainSpec,
  TILE_BLOCKS,
  WORK_PER_STEP,
  workOf,
} from '../src/vehicleMotion/terrainColliders.ts';
import { pieceColliders, type TerrainPatch, type TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { scale } from './snapshotTestSupport.ts';
import {
  api,
  colliderDescsOf,
  FLAT,
  GROUND_BLOCK,
  HARD,
  sourceOf,
  TERRACED,
  windowPatches,
} from './vehicleTestSupport.ts';

const s = scale.blockSize;
const REACH = { halfMetres: 12, belowMetres: 6, aboveMetres: 8 };
/**
 * Short of a block, so the window's edges cross tile lines at every offset a block can have; at the physics rate it
 * is faster than any build drives.
 */
const TRAVEL_STEP_METRES = 0.7;
const TRAVEL_STEPS = 60;
/** How far from the car's centre its wheels may stand. */
const WHEELBASE_METRES = 2;
const RAY_FROM_METRES = 40;
/**
 * The edits, as columns from a block on a tile line near the car and how many blocks each rises or sinks. They sit on
 * and beside tile lines, so a ramp a piece reads from its neighbour changes too.
 */
const EDITS: readonly (readonly [number, number, number])[] = [
  [0, 3, -1],
  [1, 3, 1],
  [-1, 4, 1],
  [8, 8, -1],
];

/** Uneven ground of one-block and two-block steps on lines that do not follow the tiles, which edits raise or dig. */
const editableGround = () => {
  const edits = new Map<string, number>();
  const source = sourceOf(
    (x, z) => GROUND_BLOCK + ((Math.floor(x / 5) + Math.floor(z / 7)) % 3) + (edits.get(`${x},${z}`) ?? 0),
  );
  return {
    source,
    edit: (x: number, z: number, blocks: number) => {
      edits.set(`${x},${z}`, (edits.get(`${x},${z}`) ?? 0) + blocks);
      source.fire({ min: [x, GROUND_BLOCK - 2, z], max: [x + 1, GROUND_BLOCK + 6, z + 1] });
    },
  };
};

/** Where a ray straight down hits each block column's centre in `range`, from `world` as it stands. */
const surface = (world: World, [x0, x1]: readonly [number, number], [z0, z1]: readonly [number, number]) => {
  world.step();
  const tops: (number | undefined)[] = [];
  for (let x = x0; x < x1; x++) {
    for (let z = z0; z < z1; z++) {
      const ray = new Ray({ x: (x + 0.5) * s, y: RAY_FROM_METRES, z: (z + 0.5) * s }, { x: 0, y: -1, z: 0 });
      const hit = world.castRay(ray, 2 * RAY_FROM_METRES, true);
      tops.push(hit ? RAY_FROM_METRES - hit.timeOfImpact : undefined);
    }
  }
  return tops;
};

const byReads = (patches: readonly TerrainPatch[]) =>
  [...patches].sort((a, b) => compareCodeUnits(JSON.stringify(a.reads), JSON.stringify(b.reads)));

/** The incremental colliders beside a fresh build of the window they stand at: their pieces and the surface each makes. */
const beside = (
  { world, colliders, source }: { world: World; colliders: TerrainColliders; source: TerrainSource },
  spec: TerrainSpec,
) => {
  const fresh = windowPatches(source, spec);
  const reference = new World({ x: 0, y: 0, z: 0 });
  for (const desc of colliderDescsOf(fresh)) {
    reference.createCollider(desc);
  }
  const [bx, bz] = [Math.floor(spec.centre.x / s), Math.floor(spec.centre.z / s)];
  const half = Math.ceil(spec.reach.halfMetres / s);
  const xs = [bx - half, bx + half + 1] as const;
  const zs = [bz - half, bz + half + 1] as const;
  const freshSurface = surface(reference, xs, zs);
  reference.free();
  return {
    pieces: byReads(colliders.patches()),
    freshPieces: byReads(fresh),
    surface: surface(world, xs, zs),
    freshSurface,
  };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** One step of the port's world, as far as the terrain colliders see it: an update, then the world steps. */
const stepAt = (colliders: TerrainColliders, spec: TerrainSpec) => {
  const update = colliders.update(spec);
  colliders.stepped();
  return update;
};

/** Steps a car standing at `spec` until the pieces its budget left waiting are built. */
const settle = (colliders: TerrainColliders, spec: TerrainSpec) => {
  do {
    stepAt(colliders, spec);
  } while (colliders.waiting > 0);
};

/** A car driving across the ground a tile line's slant, a step at a time. */
const travel = (step: number): TerrainSpec => ({
  centre: { x: step * TRAVEL_STEP_METRES, y: (GROUND_BLOCK + 2) * s, z: step * TRAVEL_STEP_METRES * 0.4 },
  reach: REACH,
});

describe('terrain colliders kept piece by piece', () => {
  it('equal a fresh build of the window after travel and after edits', () => {
    const { source, edit } = editableGround();
    const world = new World({ x: 0, y: 0, z: 0 });
    const colliders = new TerrainColliders(api, world, source);
    for (let step = 0; step < TRAVEL_STEPS; step++) {
      stepAt(colliders, travel(step));
    }
    const end = travel(TRAVEL_STEPS - 1);
    settle(colliders, end);
    const afterTravel = beside({ world, colliders, source }, end);

    const line = (metres: number) => Math.floor(metres / s / TILE_BLOCKS) * TILE_BLOCKS;
    for (const [dx, dz, blocks] of EDITS) {
      edit(line(end.centre.x) + dx, line(end.centre.z) + dz, blocks);
    }
    const edited = stepAt(colliders, end);
    settle(colliders, end);
    const afterEdits = beside({ world, colliders, source }, end);
    colliders.dispose();
    world.free();

    expect(edited?.cause).toBe('edit');
    for (const [label, compared] of Object.entries({ afterTravel, afterEdits })) {
      expect(compared.pieces, `${label}: pieces`).toEqual(compared.freshPieces);
      expect(
        compared.freshSurface.some((top) => top !== undefined),
        `${label}: a vacuous surface`,
      ).toBe(true);
      expect(compared.surface, `${label}: surface`).toEqual(compared.freshSurface);
    }
  });

  it('builds the ground around a fast car before the car reaches it', () => {
    const { source } = editableGround();
    const world = new World({ x: 0, y: 0, z: 0 });
    const colliders = new TerrainColliders(api, world, source);
    settle(colliders, travel(0));
    for (let step = 1; step < TRAVEL_STEPS; step++) {
      const update = stepAt(colliders, travel(step));
      const { x, y, z } = travel(step).centre;
      const known = [-WHEELBASE_METRES, 0, WHEELBASE_METRES].flatMap((dx) =>
        [-WHEELBASE_METRES, 0, WHEELBASE_METRES].map((dz) => colliders.covers({ x: x + dx, y, z: z + dz })),
      );
      expect(update?.near ?? 0, `step ${step}: ground built only once the car was on it`).toBe(0);
      expect(known.every(Boolean), `step ${step}: ground under the car unknown`).toBe(true);
    }
    colliders.dispose();
    world.free();
  });

  it('spends no more over a run of steps than their budget and one piece', () => {
    const { source } = editableGround();
    const world = new World({ x: 0, y: 0, z: 0 });
    const colliders = new TerrainColliders(api, world, source);
    settle(colliders, travel(0));
    let standing = new Set(colliders.patches());
    const spent: number[] = [];
    let dearest = 0;
    for (let step = 1; step < TRAVEL_STEPS; step++) {
      stepAt(colliders, travel(step));
      const built = colliders
        .patches()
        .filter((patch) => !standing.has(patch))
        .map(workOf);
      standing = new Set(colliders.patches());
      spent.push(built.reduce((sum, work) => sum + work, 0));
      dearest = Math.max(dearest, ...built);
    }
    colliders.dispose();
    world.free();

    expect(
      spent.some((work) => work > WORK_PER_STEP),
      'no step overspent',
    ).toBe(true);
    for (let first = 0; first < spent.length; first++) {
      let total = 0;
      for (let last = first; last < spent.length; last++) {
        total += spent[last]!;
        expect(total, `steps ${first + 1} to ${last + 1}`).toBeLessThanOrEqual(
          (last - first + 1) * WORK_PER_STEP + dearest,
        );
      }
    }
  });

  it('is rebuilt for an edit inside the window and not for one outside, and follows a car that falls out', () => {
    const { source, edit } = editableGround();
    const world = new World({ x: 0, y: 0, z: 0 });
    const colliders = new TerrainColliders(api, world, source);
    const spec = (y: number): TerrainSpec => ({ centre: { x: 0, y, z: 0 }, reach: REACH });
    const high = spec((GROUND_BLOCK + 2) * s + 2 * REACH.belowMetres);
    settle(colliders, high);

    const low = spec((GROUND_BLOCK + 2) * s);
    expect(stepAt(colliders, low)?.cause, 'the car fell out of its window').toBe('travel');
    settle(colliders, low);
    expect(colliders.covers(low.centre)).toBe(true);

    edit(1000, 0, 1);
    expect(stepAt(colliders, low), 'an edit far away rebuilt the window').toBeUndefined();

    edit(1, 1, 2);
    expect(stepAt(colliders, low)?.cause, 'an edit inside the window left it stale').toBe('edit');
    colliders.dispose();
    world.free();
  });

  it('puts the voxel collider top at the source ground over each sampled block', () => {
    const source = sourceOf(TERRACED, HARD);
    const centre = { x: 3.3, y: (GROUND_BLOCK + 1) * s, z: -2.7 };
    const world = new World({ x: 0, y: 0, z: 0 });
    for (const desc of colliderDescsOf(windowPatches(source, { centre, reach: REACH }))) {
      world.createCollider(desc);
    }
    const originX = Math.floor(centre.x / s);
    const originZ = Math.floor(centre.z / s);
    // The blocks either side of a terrace step differ in height, so a one-block shift along either axis lands on the
    // wrong terrace.
    const stepX = Math.round(originX / 8) * 8;
    const stepZ = Math.round(originZ / 10) * 10;
    for (const [bx, bz] of [
      [originX, originZ],
      [originX - 5, originZ + 2],
      [originX + 4, originZ - 6],
      [stepX - 1, originZ],
      [stepX, originZ],
      [originX, stepZ - 1],
      [originX, stepZ],
    ] as const) {
      const [top] = surface(world, [bx, bx + 1], [bz, bz + 1]);
      expect(top, `block ${bx},${bz}`).toBeCloseTo((TERRACED(bx, bz) + 1) * s, 6);
    }
    world.free();
  });

  it('keeps a window that reaches below the world inside it', () => {
    let lowest = Number.POSITIVE_INFINITY;
    const source = sourceOf(FLAT);
    const guarded: TerrainSource = {
      ...source,
      blockAt: (x, y, z) => {
        lowest = Math.min(lowest, y);
        return source.blockAt(x, y, z);
      },
    };
    windowPatches(guarded, { centre: { x: 0, y: s, z: 0 }, reach: REACH });
    expect(lowest).toBeGreaterThanOrEqual(source.minBlockY);
    expect(lowest, 'the window asked for no block').toBeLessThan(Number.POSITIVE_INFINITY);
  });

  it('leaves nothing behind where the window was', () => {
    const { source } = editableGround();
    const world = new World({ x: 0, y: 0, z: 0 });
    const colliders = new TerrainColliders(api, world, source);
    const spec = (x: number): TerrainSpec => ({
      centre: { x, y: (GROUND_BLOCK + 2) * s, z: 0 },
      reach: REACH,
    });
    colliders.update(spec(0));
    const left = [-30, 30] as const;
    expect(
      surface(world, left, left).some((top) => top !== undefined),
      'a vacuous window',
    ).toBe(true);
    colliders.update(spec(200));
    expect(surface(world, left, left).every((top) => top === undefined)).toBe(true);
    const own = colliders.patches().flatMap((patch) => pieceColliders(api, patch));
    expect(world.colliders.len(), "one voxel collider and the pieces' own").toBe(1 + own.length);
    colliders.dispose();
    world.free();
  });
});
