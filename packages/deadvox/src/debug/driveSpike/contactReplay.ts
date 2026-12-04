import { type PlacedFitting, suspensionOf } from '@skelly/engine/vehicles';
import { MESH_REACH } from '@skelly/engine/world';
import { fieldTrace, type Trace } from '../../feasibility/trace.ts';
import type { CarModel, WheelFitting } from './carModel.ts';
import type { SpikeApi } from './contactModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS } from './contactModels.ts';
import type { DriveInput } from './driveInput.ts';
import { LAP_LIFT_METRES } from './lap.ts';
import { SpikeWorld } from './spikeWorld.ts';
import { SURFACE_KINDS, type TerrainSource } from './terrainSurfaces.ts';

/**
 * The drive spike's contact models replayed from fixed input sequences over block-scale ground, traced every step, so
 * two engines that run the same Rapier build can be compared field by field. The cars and the ground are made here
 * rather than read from content, so the replay loads in a bare page.
 */

const BLOCK_METRES = 0.5;
const GROUND_BLOCK = 10;

/** Flat ground with a one-block step and then a row of one-block kerbs across the car's path along +x. */
const groundBlock = (x: number): number => {
  if (x >= 16 && x < 28) {
    return GROUND_BLOCK + 1;
  }
  return x >= 40 && x < 72 && x % 8 === 0 ? GROUND_BLOCK + 1 : GROUND_BLOCK;
};

/** The replay's ground block, by runtime id: solid ground that raises slopes. */
const GROUND = 1;
const ground: TerrainSource = {
  blockSize: BLOCK_METRES,
  minBlockY: 0,
  blocks: [{ solid: false }, { solid: true, rampLength: MESH_REACH }],
  blockAt: (x, y) => (y <= groundBlock(x) ? GROUND : 0),
  watch: () => () => undefined,
};

const wheel = (fittingId: string, x: number, z: number, front: boolean): WheelFitting => ({
  fittingId,
  axle: [x, 0.32, z],
  rollingRadiusMetres: 0.32,
  widthMetres: 0.2,
  massKg: 20,
  spins: true,
  steered: front,
  driven: !front,
  sprung: true,
});

/** A car of one hull box on wheels at `axleZs`, front first: the first axle steers and the others drive. */
const carOn = (
  axleZs: readonly number[],
  halfLength: number,
  inertiaDiagonal: CarModel['inertiaDiagonal'],
): CarModel => {
  const wheels = axleZs.flatMap((z, index) => [
    wheel(`axle-${index}-left`, 0.75, z, index === 0),
    wheel(`axle-${index}-right`, -0.75, z, index === 0),
  ]);
  const hull = [{ min: [-0.85, 0.35, -halfLength], max: [0.85, 1.4, halfLength] }] as const;
  return {
    massKg: 1200,
    centreOfMass: [0, 0.6, 0],
    inertiaDiagonal,
    hullBoxes: hull,
    boxes: [
      ...hull,
      ...wheels.map(
        ({ axle: [x, y, z] }) => ({ min: [x - 0.1, y - 0.32, z - 0.32], max: [x + 0.1, y + 0.32, z + 0.32] }) as const,
      ),
    ],
    wheels,
    beams: [],
    bars: [],
  };
};

const SOLID_AXLE = { suspension: { kind: 'solid', articulationMetres: 0.4, springTrackMetres: 1 } } as const;
const ANTI_ROLL_AXLE = {
  antiRoll: { stiffnessNewtonsPerMetre: 20_000, dampingNewtonSimSecondsPerMetre: 1500 },
} as const;

/**
 * A car from `carOn` with its two wheels on each axle resting on one axle part, which couples them as the part says, so
 * the step and the kerbs reach both. `carOn` lays an axle's two wheels side by side.
 */
const onAxleParts = (car: CarModel, axle: Pick<PlacedFitting, 'suspension' | 'antiRoll'>): CarModel => {
  const axleOf = (wheelIndex: number) => `axle-${Math.floor(wheelIndex / 2)}`;
  const fittings = car.wheels.flatMap(({ fittingId }, index) => [
    ...(index % 2 === 0 ? [{ id: axleOf(index), supportedBy: [], ...axle }] : []),
    { id: fittingId!, supportedBy: [axleOf(index)] },
  ]);
  const { beams, bars } = suspensionOf(fittings, car.wheels);
  return { ...car, beams, bars };
};

const WEAVE_TICKS = 180;

/** A triangle wave, because engines round `Math.sin` differently and the input must not be what differs. */
const weave = (tick: number): number => 0.25 * (1 - Math.abs((((4 * tick) / WEAVE_TICKS) % 4) - 2));

const keys = (held: Partial<DriveInput>): DriveInput => ({
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  reverse: false,
  ...held,
});

/** The input held on a step, from its number. */
type Drive = (tick: number) => DriveInput;

/**
 * Full throttle with a weave, so a car that reaches the step or the kerbs meets them at an angle and every wheel
 * loads differently. Not every model gets that far; the stage holds each only to moving.
 */
const throttleAndWeave: Drive = (tick) => keys({ throttle: 1, steer: weave(tick) });

// The slowest model needs this long to move the car well clear of its start before the brake.
const BRAKE_FROM_TICK = 240;
const HANDBRAKE_FROM_TICK = 290;
const REVERSE_FROM_TICK = 340;

/** Throttle, then brake, then handbrake, then reverse, weaving throughout, so each of those inputs shapes the trace. */
const brakeHandbrakeReverse: Drive = (tick) => {
  const steer = weave(tick);
  if (tick < BRAKE_FROM_TICK) {
    return keys({ throttle: 1, steer });
  }
  if (tick < HANDBRAKE_FROM_TICK) {
    return keys({ brake: 1, steer });
  }
  if (tick < REVERSE_FROM_TICK) {
    return keys({ handbrake: true, steer });
  }
  return keys({ throttle: 1, reverse: true, steer });
};

const hatchback = carOn([1.3, -1.3], 2.1, [1874, 2053, 399]);
const threeAxle = carOn([2.2, 0, -2.2], 3, [2900, 3100, 650]);

/** The cars and drives replayed, by name. */
const SCENARIOS: Readonly<Record<string, { readonly car: CarModel; readonly drive: Drive; readonly steps: number }>> = {
  'four-wheel throttle': { car: hatchback, drive: throttleAndWeave, steps: 360 },
  'four-wheel brake handbrake reverse': { car: hatchback, drive: brakeHandbrakeReverse, steps: 460 },
  'three-axle throttle': { car: threeAxle, drive: throttleAndWeave, steps: 360 },
  'four-wheel solid axles throttle': { car: onAxleParts(hatchback, SOLID_AXLE), drive: throttleAndWeave, steps: 360 },
  'four-wheel anti-roll bars throttle': {
    car: onAxleParts(hatchback, ANTI_ROLL_AXLE),
    drive: throttleAndWeave,
    steps: 360,
  },
};

/** One scenario on one model and surface: the per-step trace of the car's pose, and the farthest the car got from its start. */
export interface ContactReplay {
  readonly trace: Trace[];
  readonly movedMetres: number;
}

/** Every scenario on every contact model and surface, keyed `"<scenario> <model> <surface>"`. */
export function runContactReplay(api: SpikeApi) {
  const replays: Record<string, ContactReplay> = {};
  for (const [name, { car, drive, steps }] of Object.entries(SCENARIOS)) {
    for (const contact of CONTACT_MODEL_NAMES) {
      for (const surface of SURFACE_KINDS) {
        const spike = new SpikeWorld({ api, source: ground, surface });
        const start = { position: [1, (GROUND_BLOCK + 1) * BLOCK_METRES, 0], yaw: Math.PI / 2 } as const;
        spike.addCar(car, start, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
        const trace: Trace[] = [];
        let farthestSquared = 0;
        for (let tick = 0; tick < steps; tick++) {
          spike.driveInput = drive(tick);
          spike.step();
          const { position, rotation } = spike.carPose()!;
          const [dx, dz] = [position.x - start.position[0], position.z - start.position[2]];
          farthestSquared = Math.max(farthestSquared, dx * dx + dz * dz);
          trace.push(
            fieldTrace(tick, [
              ['position', { ...position }],
              ['rotation', { ...rotation }],
            ]),
          );
        }
        spike.dispose();
        replays[`${name} ${contact} ${surface}`] = { trace, movedMetres: Math.sqrt(farthestSquared) };
      }
    }
  }
  return replays;
}
