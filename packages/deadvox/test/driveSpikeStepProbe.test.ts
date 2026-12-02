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
import { DEFAULT_RAMP_RUN_CELLS, patchColliders, type SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { axlesOf, GRAVITY } from '../src/debug/driveSpike/vehicleFrame.ts';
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

/** The hill rises a block per run of cells, the run the ramps surface lays one block over, so ramps make it one slope. */
const HILL_RUN_CELLS = DEFAULT_RAMP_RUN_CELLS;
const HILL_FROM_BLOCK = 20;
const HILL_RISE_BLOCKS = 4;
const HILL_TOP_CELLS = 24;
const HILL_TO_BLOCK = HILL_FROM_BLOCK + 2 * HILL_RISE_BLOCKS * HILL_RUN_CELLS + HILL_TOP_CELLS;
/** The speeds the hill is driven at: a crawl, and the cruise the driving was built at. */
const HILL_SPEEDS = [3, 8] as const;
const HILL_SECONDS = 30;
/** Long enough for every build to reach its speed before the foot of the hill. */
const HILL_RUN_UP_METRES = 20;
const HILL_SURFACES: readonly SurfaceKind[] = ['voxels', 'ramps'];
/** A car with no wheel touching for this long has been launched; a single step's bounce does not count. */
const AIRBORNE_STEPS = Math.ceil(0.2 / STEP_SECONDS);

/** Up one block per run, along the top, and down again, all along z: a crest at each end of the top. */
const hill = (_x: number, z: number): number => {
  const up = Math.floor((z - HILL_FROM_BLOCK) / HILL_RUN_CELLS) + 1;
  const down = Math.floor((HILL_TO_BLOCK - 1 - z) / HILL_RUN_CELLS) + 1;
  return GROUND_BLOCK + Math.max(0, Math.min(up, down, HILL_RISE_BLOCKS));
};

/** How a run over the hill ended: over it, or stopped with the nose `noseIn` metres past the hill's foot. */
const hillEnd = (over: boolean, noseIn: number): string => (over ? 'over' : `stopped ${noseIn.toFixed(1)} m in`);

const throttleFor = (speed: number, target: number): number => Math.min(1, Math.max(0.05, target - speed + 0.4));

/**
 * Drives the car over the hill at a held speed and reads, while it is on the hill, how long it flew, whether it turned
 * over, and for each axle how often it carried nothing and the most of the car's weight it took.
 */
const crossHill = (
  { model, placement }: ParkedCar,
  surface: SurfaceKind,
  contact: 'arcade' | 'raycast',
  speed: number,
) => {
  const spike = new SpikeWorld({ api, source: sourceOf(hill), surface });
  spike.addCar(
    model,
    { ...placement, position: [0, placement.position[1], -HILL_RUN_UP_METRES], yaw: 0 },
    LIFT_METRES,
    CONTACT_MODELS[contact],
  );
  const axles = axlesOf(model);
  const weight = model.massKg * GRAVITY;
  const nose = Math.max(...model.hullBoxes.map(({ max }) => max[2]));
  const tail = Math.min(...model.hullBoxes.map(({ min }) => min[2]));
  const [from, to] = [HILL_FROM_BLOCK * BLOCK, HILL_TO_BLOCK * BLOCK];
  const startHeight = spike.carPose()!.position.y;
  const unloaded = axles.map(() => 0);
  const peak = axles.map(() => 0);
  let onHill = 0;
  let airborne = 0;
  let longestAir = 0;
  let launches = 0;
  let fewestTouching = model.wheels.length;
  let lowestUp = 1;
  let steepest = 0;
  let highest = 0;
  for (let tick = 0; tick < HILL_SECONDS / STEP_SECONDS && spike.carPose()!.position.z + tail < to; tick++) {
    spike.driveInput = { ...IDLE_INPUT, throttle: throttleFor(spike.carPose()!.speed, speed) };
    spike.step();
    const pose = spike.carPose()!;
    if (pose.position.z + nose < from || pose.position.z + tail > to) {
      continue;
    }
    highest = Math.max(highest, pose.position.y - startHeight);
    const wheels = spike.wheelPoses();
    const touching = wheels.filter(({ inContact }) => inContact).length;
    onHill += 1;
    fewestTouching = Math.min(fewestTouching, touching);
    airborne = touching === 0 ? airborne + 1 : 0;
    longestAir = Math.max(longestAir, airborne);
    launches += airborne === AIRBORNE_STEPS ? 1 : 0;
    const turn = new Quaternion(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w);
    lowestUp = Math.min(lowestUp, new Vector3(0, 1, 0).applyQuaternion(turn).y);
    steepest = Math.max(steepest, Math.abs(Math.asin(new Vector3(0, 0, 1).applyQuaternion(turn).y)));
    axles.forEach((axle, order) => {
      const load = axle.reduce((sum, index) => sum + (wheels[index]!.loadNewtons ?? 0), 0);
      unloaded[order]! += axle.every((index) => !wheels[index]!.inContact) ? 1 : 0;
      peak[order] = Math.max(peak[order]!, load / weight);
    });
  }
  const pose = spike.carPose()!;
  spike.dispose();
  const verdict = lowestUp < 0 ? 'overturned' : hillEnd(pose.position.z + tail >= to, pose.position.z + nose - from);
  const share = (count: number) => `${Math.round((100 * count) / Math.max(1, onHill))}%`;
  return {
    pose,
    line:
      `${verdict} | ${highest.toFixed(2)} m | ${(longestAir * STEP_SECONDS).toFixed(2)} s, ${launches} | ${fewestTouching} of ${model.wheels.length} | ` +
      `${((steepest * 180) / Math.PI).toFixed(0)}° | ${unloaded.map(share).join(' / ')} | ${peak.map((value) => value.toFixed(2)).join(' / ')}`,
  };
};

// Whether a long build's middle axle carries over a crest or hangs, and whether a heavy one flies off the top, are the
// models' results, so like the step's verdicts they are reported, not asserted.
sweepGroup('hill crest probe', () => {
  it('reports how the heaviest four-wheel-drive build and each build on more than two axles go over a hill of one-block rises', () => {
    const steerable = parkedCars().filter(({ model }) => model.wheels.some(({ steered }) => steered));
    const allDriven = steerable.filter(
      ({ model }) => axlesOf(model).length === 2 && model.wheels.every(({ driven }) => driven),
    );
    const reference = allDriven.reduce((best, each) => (each.model.massKg > best.model.massKg ? each : best));
    const cars = [reference, ...steerable.filter(({ model }) => axlesOf(model).length > 2)];
    expect(cars.length, 'a two-axle build and a build on more axles').toBeGreaterThan(1);
    const report = [
      `Hill: ${HILL_RISE_BLOCKS} rises of ${BLOCK} m every ${HILL_RUN_CELLS * BLOCK} m, ${HILL_TOP_CELLS * BLOCK} m of top, down the same`,
      '| Car | Model | Surface | m/s | End | Highest | Longest air, launches | Fewest wheels down | Steepest pitch | Steps each axle hung, front first | Peak axle load share, front first |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
    ];
    for (const car of cars) {
      for (const contact of ['arcade', 'raycast'] as const) {
        for (const surface of HILL_SURFACES) {
          for (const speed of HILL_SPEEDS) {
            const { pose, line } = crossHill(car, surface, contact, speed);
            const cell = `${car.blueprint} | ${contact} | ${surface} | ${speed}`;
            report.push(`| ${cell} | ${line} |`);
            expect(Number.isFinite(pose.position.x + pose.position.y + pose.position.z), cell).toBe(true);
          }
        }
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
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
