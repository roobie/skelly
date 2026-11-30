import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, ColliderDesc, Ray, RigidBodyDesc, rapierWasmUrl, World } from '../src/core/rapier.ts';
import { type CarModel, carModelOf, parkedPlacementOf } from '../src/debug/driveSpike/carModel.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { patchCovers, type SurfaceKind, type TerrainSource } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';

const api = { World, RigidBodyDesc, ColliderDesc, Ray };
const SPIKE_CARS = ['hatchback', 'classic_4x4'] as const;
const SURFACES: readonly SurfaceKind[] = ['voxels', 'heightfield'];
const LIFT_METRES = 1;
/** Far enough to fall out of the first window's slack before landing. */
const DROP_METRES = 4;
const SETTLE_SECONDS = 8;
/** What the contact solver may let a car sink into either surface, and how far its lowest point may hover. */
const CONTACT_METRES = 0.05;
const AT_REST_SPEED = 0.05;
const GROUND_BLOCK = 10;
const s = scale.blockSize;

/** Ground that climbs one block every `blocksPerRise` blocks along +x, or none: the voxels step, the smooth ground ramps. */
const groundOver = (blocksPerRise: number | undefined): TerrainSource => {
  const topBlock = (x: number) => GROUND_BLOCK + (blocksPerRise === undefined ? 0 : Math.floor(x / blocksPerRise));
  return {
    blockSize: s,
    solid: (x, y) => y <= topBlock(x),
    smoothGroundAt: (xm) => (GROUND_BLOCK + 1) * s + (blocksPerRise === undefined ? 0 : xm / blocksPerRise) * s,
  };
};

const GROUNDS = { flat: groundOver(undefined), sloped: groundOver(8) };

const modelOf = (blueprint: string): { model: CarModel; placement: ReturnType<typeof parkedPlacementOf> } => {
  const { inventory } = createRuntime();
  const id = inventory.registerVehicle({
    placementKey: `spike.${blueprint}`,
    blueprint,
    origin: [0, GROUND_BLOCK + 1, 0],
    facing: 'n',
  });
  const vehicle = inventory.vehicles.get(id)!;
  return { model: carModelOf(registry, vehicle, s), placement: parkedPlacementOf(registry, vehicle, s) };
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
const clearances = (spike: SpikeWorld, model: CarModel): number[] => {
  const pose = spike.carPose()!;
  return model.boxes.flatMap(({ min, max }) =>
    [min[0], max[0]].flatMap((x) =>
      [min[2], max[2]].map((z) => {
        const corner = worldPoint(pose, [x, min[1], z]);
        const top = spike.terrainTopAt(corner.x, corner.z, corner.y + 4);
        return top === undefined ? Number.NaN : corner.y - top;
      }),
    ),
  );
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('spike car on terrain colliders', () => {
  const cars = Object.fromEntries(SPIKE_CARS.map((blueprint) => [blueprint, modelOf(blueprint)]));

  for (const blueprint of SPIKE_CARS) {
    for (const [groundName, source] of Object.entries(GROUNDS)) {
      for (const surface of SURFACES) {
        it(`rests ${blueprint} on ${groundName} ${surface} without sinking in or passing through`, () => {
          const { model, placement } = cars[blueprint]!;
          const spike = new SpikeWorld({ api, source, surface });
          spike.addCar(model, placement, LIFT_METRES);
          let deepest = Number.POSITIVE_INFINITY;
          let belowSurface = false;
          for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
            spike.step();
            const centre = worldPoint(spike.carPose()!, model.centreOfMass);
            const top = spike.terrainTopAt(centre.x, centre.z, centre.y + 4);
            belowSurface ||= top === undefined || centre.y < top;
            deepest = Math.min(deepest, ...clearances(spike, model));
          }
          const pose = spike.carPose()!;
          const resting = clearances(spike, model);
          spike.dispose();

          expect(belowSurface, 'the body passed through the terrain').toBe(false);
          expect(pose.speed).toBeLessThan(AT_REST_SPEED);
          expect(pose.angularSpeed).toBeLessThan(AT_REST_SPEED);
          expect(deepest).toBeGreaterThan(-CONTACT_METRES);
          expect(Math.min(...resting), 'the car hangs above its terrain').toBeLessThan(CONTACT_METRES);
        });
      }
    }
  }

  it('steps the clock it is given and no more, and not backwards', () => {
    const { model, placement } = cars.hatchback!;
    const spike = new SpikeWorld({ api, source: GROUNDS.flat, surface: 'voxels' });
    spike.addCar(model, placement, LIFT_METRES);
    expect(spike.advance(100)).toBe(0);
    expect(spike.advance(100 + 3 * STEP_SECONDS)).toBe(3);
    expect(spike.advance(100 + 3 * STEP_SECONDS)).toBe(0);
    expect(spike.advance(10)).toBe(0);
    expect(spike.advance(10 + STEP_SECONDS)).toBe(1);
    spike.dispose();
  });

  for (const surface of SURFACES) {
    it(`rebuilds the ${surface} window around a car that falls out of it`, () => {
      const { model, placement } = cars.hatchback!;
      const spike = new SpikeWorld({ api, source: GROUNDS.flat, surface });
      spike.addCar(model, placement, DROP_METRES);
      const first = spike.terrainPatch;
      for (let tick = 0; tick < 2 / STEP_SECONDS; tick++) {
        spike.step();
      }
      const end = spike.carPose()!.position;
      const top = spike.terrainTopAt(end.x, end.z, end.y + 4);
      spike.dispose();

      expect(spike.terrainPatch, 'the window was never rebuilt').not.toBe(first);
      expect(top === undefined || end.y > top - CONTACT_METRES, 'the car left the terrain behind').toBe(true);
    });
  }

  it('lets a window go stale only while the car is well inside it', () => {
    const reach = { halfMetres: 10, belowMetres: 4, aboveMetres: 6 };
    const built = { x: 0, y: 0, z: 0 };
    expect(patchCovers(built, { x: 0, y: 0, z: 0 }, reach, 3)).toBe(true);
    for (const outside of [
      { x: 8, y: 0, z: 0 },
      { x: 0, y: 0, z: -8 },
      { x: 0, y: -2, z: 0 },
      { x: 0, y: 4, z: 0 },
    ]) {
      expect(patchCovers(built, outside, reach, 3), JSON.stringify(outside)).toBe(false);
    }
  });
});
