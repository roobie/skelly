// Drives each wheeled build at full throttle at a one-block step in the ground, on each terrain collider and under
// each contact model, and prints what each did: climbed, snagged at the step, or tunnelled into the ground. What a
// model does at a step is a result of the model, so the verdicts are reported, not asserted; the one property checked
// is that every run ends in a finite pose, which a solver blow-up would break. The second probe does the same at speed,
// into a thin wall and over one-block steps, with and without swept collision.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { countText, decimalText } from '@skelly/engine/text';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, expect, it } from 'vitest';
import { awaitRapier, Cuboid, rapierWasmUrl, World } from '../src/core/rapier.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { patchColliders, type SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { upOf } from './driveSpikeRide.ts';
import {
  api,
  cruise,
  driveSpikeRegistry,
  GROUND_BLOCK,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './driveSpikeSupport.ts';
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

/** A copy of the terrain the spike's car stands on, to ask whether the car is inside it. */
const penetrationProbe = (spike: SpikeWorld, model: CarModel) => {
  const terrain = new World({ x: 0, y: 0, z: 0 });
  let probed: unknown;
  let current: ReturnType<typeof terrain.createCollider>[] = [];
  return {
    sunk: (): boolean => {
      if (spike.terrainPatch !== probed) {
        probed = spike.terrainPatch;
        // The previous window goes, as in the spike's own world, or its edges would stand in the way of the check.
        for (const collider of current) {
          terrain.removeCollider(collider, false);
        }
        current = patchColliders(api, spike.terrainPatch!).map((desc) => terrain.createCollider(desc));
        terrain.step();
      }
      return sunkIn(terrain, model, spike.carPose()!);
    },
    free: () => terrain.free(),
  };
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
  const probe = penetrationProbe(spike, model);
  let tunnelled = false;
  for (let tick = 0; tick < APPROACH_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
    tunnelled ||= probe.sunk();
  }
  const pose = spike.carPose()!;
  spike.dispose();
  probe.free();
  const climbed = pose.position.z > stepZ && pose.position.y > placement.position[1] + CLIMBED_METRES;
  const verdict = verdictOf({ tunnelled, climbed, stalled: pose.speed < STALLED_SPEED });
  return {
    verdict,
    pose,
    line: `${verdict} (${(pose.position.z - stepZ).toFixed(2)} m past the step, ${(pose.position.y - placement.position[1]).toFixed(2)} m up, speed ${pose.speed.toFixed(2)})`,
  };
};

const WALL_BLOCKS = 8;
/** What a car meets at speed, as blocks above the ground, by how many blocks past the obstacle's near face a column is. */
const OBSTACLES = {
  'thin wall': { blocksAt: (past: number) => (past === 0 ? WALL_BLOCKS : 0), passable: false },
  'step up': { blocksAt: (past: number) => (past >= 0 ? 1 : 0), passable: true },
  'step down': { blocksAt: (past: number) => (past >= 0 ? -1 : 0), passable: true },
  kerb: { blocksAt: (past: number) => (past === 0 ? 1 : 0), passable: true },
} as const;
/** The speeds the driving was built at and is now asked for, each with a run-up that reaches it under its own drive. */
const SPEED_TRIALS = [
  { speed: 10, runUpMetres: 40 },
  { speed: 28, runUpMetres: 400 },
] as const;
/** A nose this far past the obstacle's near face has cleared it. */
const CLEARED_METRES = 1;
/** The meeting starts with the nose this far before the obstacle, ahead of a ramp or a smoothed bump laid up to it. */
const WATCH_METRES = 8;
const AFTERMATH_STEPS = Math.ceil(3 / STEP_SECONDS);
const RUN_UP_STEPS_MAX = Math.ceil(60 / STEP_SECONDS);

interface Meeting {
  readonly obstacle: keyof typeof OBSTACLES;
  readonly contact: keyof typeof CONTACT_MODELS;
  readonly surface: SurfaceKind;
  readonly speed: number;
  readonly runUpMetres: number;
  readonly carCcd: boolean;
}

interface MeetingEnd {
  readonly arrived: boolean;
  readonly through: boolean;
  readonly past: boolean;
  readonly overturned: boolean;
}

const meetingVerdict = ({ arrived, through, past, overturned }: MeetingEnd): string => {
  if (!arrived) {
    return 'never arrived';
  }
  const turned = overturned ? ', overturned' : '';
  if (through) {
    return `passed through${turned}`;
  }
  return `${past ? 'past' : 'stopped'}${turned}`;
};

/**
 * Brings the car to speed, meets the obstacle at z = 0 and watches what the next seconds do to it. A wall counts as
 * passed through when the car's origin got to its far side without going over it.
 */
const meet = ({ model, placement }: ParkedCar, { obstacle, contact, surface, speed, runUpMetres, carCcd }: Meeting) => {
  const { blocksAt, passable } = OBSTACLES[obstacle];
  const spike = new SpikeWorld({ api, source: sourceOf((_x, z) => GROUND_BLOCK + blocksAt(z)), surface, carCcd });
  const nose = Math.max(...model.hullBoxes.map(({ max }) => max[2]));
  spike.addCar(
    model,
    { position: [0, placement.position[1], -runUpMetres], yaw: 0 },
    LIFT_METRES,
    CONTACT_MODELS[contact],
  );
  const probe = penetrationProbe(spike, model);
  const [, startHeight] = placement.position;
  let arrival: number | undefined;
  let sunkSteps = 0;
  let highest = 0;
  let fastest = 0;
  let lowestUp = 1;
  let aftermath = 0;
  for (let tick = 0; tick < RUN_UP_STEPS_MAX && aftermath < AFTERMATH_STEPS; tick++) {
    const before = spike.carPose()!;
    spike.driveInput = { ...IDLE_INPUT, ...cruise(before.speed, speed) };
    spike.step();
    const pose = spike.carPose()!;
    if (arrival === undefined && pose.position.z + nose >= -WATCH_METRES) {
      arrival = before.speed;
    }
    if (arrival !== undefined) {
      aftermath += 1;
      sunkSteps += probe.sunk() ? 1 : 0;
      highest = Math.max(highest, pose.position.y - startHeight);
      fastest = Math.max(fastest, pose.speed);
      lowestUp = Math.min(lowestUp, upOf(pose).y);
    }
  }
  const pose = spike.carPose()!;
  spike.dispose();
  probe.free();
  const past = pose.position.z + nose;
  const verdict = meetingVerdict({
    arrived: arrival !== undefined,
    // A heightfield has no thin wall to pass through: its kernel smooths one into a bump.
    through: !passable && surface !== 'heightfield' && pose.position.z > BLOCK && highest < WALL_BLOCKS * BLOCK,
    past: past > CLEARED_METRES,
    overturned: lowestUp < 0,
  });
  return {
    pose,
    line:
      `${verdict} | ${decimalText(arrival ?? 0)} in, ${decimalText(fastest)} peak, ${decimalText(pose.speed)} after | ` +
      `${decimalText(past)} m past | ${decimalText(highest)} m up | ${countText(sunkSteps)} steps sunk`,
  };
};

const meetings = (): Meeting[] =>
  (Object.keys(OBSTACLES) as (keyof typeof OBSTACLES)[]).flatMap((obstacle) =>
    (['arcade', 'raycast'] as const).flatMap((contact) =>
      SURFACES.flatMap((surface) =>
        SPEED_TRIALS.flatMap((trial) =>
          [true, false].map((carCcd) => ({ obstacle, contact, surface, carCcd, ...trial })),
        ),
      ),
    ),
  );

/** The 4x4, whose hull clears a block, and a low car, whose hull does not. */
const fastCars = (): ParkedCar[] => {
  const cars = parkedCars(driveSpikeRegistry());
  return ['classic_4x4', 'hatchback_ballast_front'].map((blueprint) => {
    const car = cars.find((each) => each.blueprint === blueprint);
    if (!car) {
      throw new Error(`The drive spike's content has no ${blueprint} to probe at speed`);
    }
    return car;
  });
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

sweepGroup('obstacles at speed probe', () => {
  it('reports how a car meets a thin wall and one-block steps at speed, with and without swept collision', () => {
    const report = [
      '| Car | Obstacle | Model | Surface | m/s | CCD | Verdict | Speed | Reach | Rise | Sunk |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
    ];
    const cars = fastCars();
    expect(cars.length, 'a car to probe at speed').toBeGreaterThan(0);
    for (const car of cars) {
      for (const meeting of meetings()) {
        const { obstacle, contact, surface, speed, carCcd } = meeting;
        const { pose, line } = meet(car, meeting);
        const cell = `${car.blueprint} | ${obstacle} | ${contact} | ${surface} | ${countText(speed)} | ${carCcd ? 'on' : 'off'}`;
        report.push(`| ${cell} | ${line} |`);
        expect(Number.isFinite(pose.position.x + pose.position.y + pose.position.z), cell).toBe(true);
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});
