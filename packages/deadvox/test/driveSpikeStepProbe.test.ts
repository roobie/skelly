// Drives each wheeled build at full throttle at a one-block step in the ground, on each terrain collider and under
// each contact model, and prints what each did: climbed, snagged at the step, or tunnelled into the ground. What a
// model does at a step is a result of the model, so the verdicts are reported, not asserted; the one property checked
// is that every run ends in a finite pose, which a solver blow-up would break.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, expect, it } from 'vitest';
import { awaitRapier, Cuboid, rapierWasmUrl, World } from '../src/core/rapier.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { patchColliders, type SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { api, GROUND_BLOCK, type ParkedCar, parkedCars, sourceOf } from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';

const BLOCK = scale.blockSize;
const STEP_AT_BLOCK = 12;
const APPROACH_METRES = 5;
const APPROACH_SECONDS = 12;
const LIFT_METRES = 0.2;
const CLIMBED_METRES = BLOCK * 0.8;
const STALLED_SPEED = 0.3;
/** A body box shrunk by this much on every side that still meets the terrain has sunk deeper than the contact solver's own slack. */
const PENETRATION_METRES = 0.1;
const SURFACES: readonly SurfaceKind[] = ['voxels', 'heightfield', 'ramps'];

const ground = (_x: number, z: number) => GROUND_BLOCK + (z >= STEP_AT_BLOCK ? 1 : 0);

const verdictOf = ({ tunnelled, climbed, stalled }: { tunnelled: boolean; climbed: boolean; stalled: boolean }) => {
  if (tunnelled) {
    return 'tunnelled';
  }
  if (climbed) {
    return 'climbed';
  }
  return stalled ? 'snagged' : 'still moving';
};

/** Whether any body box, shrunk by `PENETRATION_METRES`, meets the terrain: the car is inside the ground, not resting on it. */
const sunkIn = (terrain: World, { hullBoxes }: CarModel, { position, rotation }: CarPose): boolean => {
  const turn = new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
  return hullBoxes.some(({ min, max }) => {
    const half = [0, 1, 2].map((axis) => Math.max(0, (max[axis]! - min[axis]!) / 2 - PENETRATION_METRES));
    const centre = new Vector3(...([0, 1, 2].map((axis) => (min[axis]! + max[axis]!) / 2) as [number, number, number]))
      .applyQuaternion(turn)
      .add(new Vector3(position.x, position.y, position.z));
    return terrain.intersectionWithShape(centre, rotation, new Cuboid(half[0]!, half[1]!, half[2]!)) !== null;
  });
};

const approach = ({ model, placement }: ParkedCar, surface: SurfaceKind, contact: keyof typeof CONTACT_MODELS) => {
  const spike = new SpikeWorld({ api, source: sourceOf(ground), surface });
  const stepZ = STEP_AT_BLOCK * BLOCK;
  spike.addCar(
    model,
    { ...placement, position: [0, placement.position[1], stepZ - APPROACH_METRES], yaw: 0 },
    LIFT_METRES,
    CONTACT_MODELS[contact],
  );
  spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
  const terrain = new World({ x: 0, y: 0, z: 0 });
  let probed: unknown;
  let current: ReturnType<typeof terrain.createCollider>[] = [];
  let tunnelled = false;
  for (let tick = 0; tick < APPROACH_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
    if (spike.terrainPatch !== probed) {
      probed = spike.terrainPatch;
      // The previous window goes, as in the spike's own world, or its edges would stand in the way of the check.
      for (const collider of current) {
        terrain.removeCollider(collider, false);
      }
      current = patchColliders(api, spike.terrainPatch!).map((desc) => terrain.createCollider(desc));
      terrain.step();
    }
    tunnelled ||= sunkIn(terrain, model, spike.carPose()!);
  }
  const pose = spike.carPose()!;
  spike.dispose();
  terrain.free();
  const climbed = pose.position.z > stepZ && pose.position.y > placement.position[1] + CLIMBED_METRES;
  const verdict = verdictOf({ tunnelled, climbed, stalled: pose.speed < STALLED_SPEED });
  return {
    verdict,
    pose,
    line: `${verdict} (${(pose.position.z - stepZ).toFixed(2)} m past the step, ${(pose.position.y - placement.position[1]).toFixed(2)} m up, speed ${pose.speed.toFixed(2)})`,
  };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

sweepGroup('one-block step probe', () => {
  it('reports how each wheeled build meets a one-block step under each contact model', () => {
    const report: string[] = [];
    const wheeled = parkedCars().filter(({ model }) => model.wheels.length >= 3);
    expect(wheeled.length, 'a wheeled car to probe').toBeGreaterThan(0);
    for (const car of wheeled) {
      const radii = [...new Set(car.model.wheels.map(({ rollingRadiusMetres }) => rollingRadiusMetres.toFixed(2)))];
      report.push(`${car.blueprint} (wheel radius ${radii.join('/')} m, step ${BLOCK} m)`);
      for (const contact of CONTACT_MODEL_NAMES) {
        for (const surface of SURFACES) {
          const { pose, line } = approach(car, surface, contact);
          report.push(`  ${contact} on ${surface}: ${line}`);
          expect(
            Number.isFinite(pose.position.x + pose.position.y + pose.position.z),
            `${car.blueprint} ${contact} ${surface}`,
          ).toBe(true);
        }
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});
