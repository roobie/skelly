import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, Ray, rapierWasmUrl, World } from '../src/core/rapier.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import {
  HEIGHTFIELD_KERNEL_BLOCKS,
  type SurfaceKind,
  type TerrainPatch,
  type TerrainSource,
} from '../src/debug/driveSpike/terrainSurfaces.ts';
import {
  api,
  colliderDescsOf,
  FLAT,
  GROUND_BLOCK,
  type Ground,
  sourceOf,
  TERRACED,
  wheeledCars,
  windowPatches,
} from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';

const LIFT_METRES = 1;
/** Far enough to fall out of the first window's slack before landing. */
const DROP_METRES = 4;
const SETTLE_SECONDS = 8;
/** What the contact solver may let a car sink into either surface, and how far its lowest point may hover. */
const CONTACT_METRES = 0.05;
const AT_REST_SPEED = 0.05;
/** A ray that lands on the seam between two heightfield triangles can slip through, so a miss is retried aside. */
const SEAM_RETRY_METRES = 1e-3;
const PLACEMENT_TOLERANCE_METRES = 0.01;
const s = scale.blockSize;

/** The terrain collider alone in a world of its own, which the spike's world does not expose and the test must not alter. */
class ColliderProbe {
  private readonly world = new World({ x: 0, y: 0, z: 0 });
  constructor(patches: readonly TerrainPatch[]) {
    for (const desc of colliderDescsOf(patches)) {
      this.world.createCollider(desc);
    }
    // Rays see only what a step has put in the query pipeline.
    this.world.step();
  }

  top(x: number, z: number, fromY: number): number | undefined {
    for (const aside of [0, SEAM_RETRY_METRES]) {
      const hit = this.world.castRay(
        new Ray({ x: x + aside, y: fromY, z: z + aside }, { x: 0, y: -1, z: 0 }),
        100,
        true,
      );
      if (hit) {
        return fromY - hit.timeOfImpact;
      }
    }
    return undefined;
  }

  free(): void {
    this.world.free();
  }
}

/** Probes of the colliders a spike has built, one per change to them. */
const probesOf = () => {
  const probes = new Map<number, ColliderProbe>();
  return {
    of: (spike: SpikeWorld) => {
      let probe = probes.get(spike.terrainRevision);
      if (!probe) {
        probe = new ColliderProbe(spike.terrainPatches());
        probes.set(spike.terrainRevision, probe);
      }
      return probe;
    },
    free: () => {
      for (const probe of probes.values()) {
        probe.free();
      }
    },
  };
};

/** A body-frame point in the world, for a body turned by `q` about its position. */
const worldPoint = (pose: NonNullable<ReturnType<SpikeWorld['carPose']>>, [x, y, z]: readonly number[]) => {
  const { x: qx, y: qy, z: qz, w: qw } = pose.rotation;
  const tx = 2 * (qy * z! - qz * y!);
  const ty = 2 * (qz * x! - qx * z!);
  const tz = 2 * (qx * y! - qy * x!);
  return {
    x: pose.position.x + x! + qw * tx + (qy * tz - qz * ty),
    y: pose.position.y + y! + qw * ty + (qz * tx - qx * tz),
    z: pose.position.z + z! + qw * tz + (qx * ty - qy * tx),
  };
};

/** How far each lower box corner stands above the terrain collider beneath it; negative is inside it. */
const clearances = (spike: SpikeWorld, model: CarModel, probes: ReturnType<typeof probesOf>): number[] => {
  const pose = spike.carPose()!;
  const probe = probes.of(spike);
  return model.boxes.flatMap(({ min, max }) =>
    [min[0], max[0]].flatMap((x) =>
      [min[2], max[2]].map((z) => {
        const corner = worldPoint(pose, [x, min[1], z]);
        const top = probe.top(corner.x, corner.z, corner.y + 4);
        return top === undefined ? Number.NaN : corner.y - top;
      }),
    ),
  );
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('spike car on terrain colliders', () => {
  const cars = wheeledCars(2);

  it('finds wheeled builds to test with', () => {
    expect(cars).toHaveLength(2);
  });

  // A pairwise cover of car x ground x surface: every pair of values meets in at least one row.
  const settleRows: readonly [number, string, Ground, SurfaceKind][] = [
    [0, 'flat', FLAT, 'voxels'],
    [0, 'terraced', TERRACED, 'heightfield'],
    [1, 'flat', FLAT, 'heightfield'],
    [1, 'terraced', TERRACED, 'voxels'],
  ];
  for (const [car, groundName, ground, surface] of settleRows) {
    it(`rests wheeled build ${car} on ${groundName} ${surface} without sinking in or passing through`, () => {
      const { model, placement } = cars[car]!;
      const spike = new SpikeWorld({ api, source: sourceOf(ground), surface });
      const probes = probesOf();
      spike.addCar(model, placement, LIFT_METRES);
      let deepest = Number.POSITIVE_INFINITY;
      let belowSurface = false;
      for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
        spike.step();
        const centre = worldPoint(spike.carPose()!, model.centreOfMass);
        const top = probes.of(spike).top(centre.x, centre.z, centre.y + 4);
        belowSurface ||= top === undefined || centre.y < top;
        deepest = Math.min(deepest, ...clearances(spike, model, probes));
      }
      const pose = spike.carPose()!;
      const resting = clearances(spike, model, probes);
      spike.dispose();
      probes.free();

      expect(belowSurface, 'the body passed through the terrain').toBe(false);
      expect(pose.speed).toBeLessThan(AT_REST_SPEED);
      expect(pose.angularSpeed).toBeLessThan(AT_REST_SPEED);
      expect(deepest).toBeGreaterThan(-CONTACT_METRES);
      expect(Math.min(...resting), 'the car hangs above its terrain').toBeLessThan(CONTACT_METRES);
    });
  }

  it('steps the clock it is given and no more, and not backwards', () => {
    const { model, placement } = cars[0]!;
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
    spike.addCar(model, placement, LIFT_METRES);
    expect(spike.advance(100)).toBe(0);
    expect(spike.advance(100 + 3 * STEP_SECONDS)).toBe(3);
    expect(spike.advance(100 + 3 * STEP_SECONDS)).toBe(0);
    expect(spike.advance(10)).toBe(0);
    expect(spike.advance(10 + STEP_SECONDS)).toBe(1);
    spike.dispose();
  });

  for (const surface of ['voxels', 'heightfield'] as const) {
    it(`rebuilds the ${surface} window around a car that falls out of it`, () => {
      const { model, placement } = cars[0]!;
      const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface });
      const probes = probesOf();
      spike.addCar(model, placement, DROP_METRES);
      const first = spike.terrainRevision;
      for (let tick = 0; tick < 2 / STEP_SECONDS; tick++) {
        spike.step();
      }
      const end = spike.carPose()!.position;
      const top = probes.of(spike).top(end.x, end.z, end.y + 4);
      spike.dispose();
      probes.free();

      expect(spike.terrainRevision, 'the window was never rebuilt').not.toBe(first);
      expect(top, 'the rebuilt window has no ground under the car').toBeDefined();
      expect(end.y).toBeGreaterThan(top! - CONTACT_METRES);
    });
  }

  for (const surface of ['voxels', 'heightfield'] as const) {
    it(`rebuilds the ${surface} window for an edit inside it and not for one outside`, () => {
      let raised = 0;
      const source = sourceOf((x, z) => FLAT(x, z) + raised);
      const { model, placement } = cars[0]!;
      const spike = new SpikeWorld({ api, source, surface });
      const probes = probesOf();
      spike.addCar(model, placement, LIFT_METRES);
      const causes: string[] = [];
      spike.onRebuild = ({ cause }) => causes.push(cause);
      const above = Math.max(...spike.terrainPatches().map(({ reads }) => reads.max[1]));

      source.fire({ min: [1000, 0, 1000], max: [1001, above, 1001] });
      spike.step();
      expect(causes, 'an edit far away rebuilt the window').not.toContain('edit');

      raised = 2;
      source.fire({ min: [0, GROUND_BLOCK, 0], max: [1, GROUND_BLOCK + 3, 1] });
      spike.step();
      const top = probes.of(spike).top(0.3, 0.3, (GROUND_BLOCK + 6) * s);
      spike.dispose();
      probes.free();

      expect(causes.at(-1), 'an edit inside the window left it stale').toBe('edit');
      expect(top).toBeCloseTo((GROUND_BLOCK + raised + 1) * s, 1);
    });
  }
});

describe('terrain colliders against their source', () => {
  const centre = { x: 3.3, y: (GROUND_BLOCK + 1) * s, z: -2.7 };
  const reach = { halfMetres: 8, belowMetres: 6, aboveMetres: 8 };
  const topOfColumn = (x: number, z: number) => (TERRACED(x, z) + 1) * s;

  it('puts the voxel collider top at the source ground over each sampled block', () => {
    const probe = new ColliderProbe(windowPatches(sourceOf(TERRACED), { kind: 'voxels', centre, reach }));
    const originX = Math.floor(centre.x / s);
    const originZ = Math.floor(centre.z / s);
    // TERRACED steps every 8 blocks in x and 10 in z: the blocks either side of a step differ in height, so a
    // one-block shift along either axis lands on the wrong terrace.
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
      const top = probe.top((bx + 0.5) * s, (bz + 0.5) * s, 12 * s * 2);
      expect(top, `block ${bx},${bz}`).toBeCloseTo(topOfColumn(bx, bz), 6);
    }
    probe.free();
  });

  it('puts the heightfield collider top at the mean of the column tops within the kernel at each sampled corner', () => {
    const probe = new ColliderProbe(windowPatches(sourceOf(TERRACED), { kind: 'heightfield', centre, reach }));
    const columns = 2 * HEIGHTFIELD_KERNEL_BLOCKS;
    for (const [dx, dz] of [
      [0, 0],
      [-5, 2],
      [4, -6],
      [7, 7],
      [-7, -3],
    ] as const) {
      const cx = Math.floor(centre.x / s) + dx;
      const cz = Math.floor(centre.z / s) + dz;
      let sum = 0;
      for (let ix = 0; ix < columns; ix++) {
        for (let iz = 0; iz < columns; iz++) {
          sum += topOfColumn(cx - HEIGHTFIELD_KERNEL_BLOCKS + ix, cz - HEIGHTFIELD_KERNEL_BLOCKS + iz);
        }
      }
      const mean = sum / (columns * columns);
      const top = probe.top(cx * s, cz * s, 12 * s * 2);
      expect(top, `corner ${cx},${cz}`).toBeDefined();
      expect(Math.abs(top! - mean)).toBeLessThan(PLACEMENT_TOLERANCE_METRES);
    }
    probe.free();
  });

  it('keeps a window that reaches below the world inside it', () => {
    const lowCentre = { x: 0, y: s, z: 0 };
    for (const kind of ['voxels', 'heightfield'] as const) {
      const queried: number[] = [];
      const source = sourceOf(FLAT);
      const guarded: TerrainSource = {
        ...source,
        blockAt: (x, y, z) => {
          queried.push(y);
          return source.blockAt(x, y, z);
        },
      };
      windowPatches(guarded, { kind, centre: lowCentre, reach });
      expect(Math.min(...queried), kind).toBeGreaterThanOrEqual(source.minBlockY);
    }
  });
});
