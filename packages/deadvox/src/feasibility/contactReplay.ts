import type { RapierApi } from '../core/rapier.ts';
import type { CarModel, WheelFitting } from '../debug/driveSpike/carModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS } from '../debug/driveSpike/contactModels.ts';
import type { DriveInput } from '../debug/driveSpike/driveInput.ts';
import { LAP_LIFT_METRES } from '../debug/driveSpike/lap.ts';
import { SpikeWorld } from '../debug/driveSpike/spikeWorld.ts';
import { SURFACE_KINDS, type TerrainSource } from '../debug/driveSpike/terrainSurfaces.ts';
import { fieldTrace, type Trace } from './trace.ts';

/**
 * The drive spike's contact models replayed from one input sequence over block-scale ground, traced every step, so
 * two engines that run the same Rapier build can be compared field by field. The car and the ground are made here
 * rather than read from content, so the replay loads in a bare page.
 */

const BLOCK_METRES = 0.5;
const GROUND_BLOCK = 10;
const STEPS = 360;

/** Flat ground with a one-block step and then a row of one-block kerbs across the car's path along +x. */
const groundBlock = (x: number): number => {
  if (x >= 16 && x < 28) {
    return GROUND_BLOCK + 1;
  }
  return x >= 40 && x < 72 && x % 8 === 0 ? GROUND_BLOCK + 1 : GROUND_BLOCK;
};

const ground: TerrainSource = {
  blockSize: BLOCK_METRES,
  minBlockY: 0,
  solid: (x, y) => y <= groundBlock(x),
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
});

const wheels = [
  wheel('front-left', 0.75, 1.3, true),
  wheel('front-right', -0.75, 1.3, true),
  wheel('rear-left', 0.75, -1.3, false),
  wheel('rear-right', -0.75, -1.3, false),
];
const hull = [{ min: [-0.85, 0.35, -2.1], max: [0.85, 1.4, 2.1] }] as const;

/** A plain hatchback-sized car: one hull box on four wheels, driven at the rear and steered at the front. */
const car: CarModel = {
  massKg: 1200,
  centreOfMass: [0, 0.6, 0],
  inertiaDiagonal: [1874, 2053, 399],
  hullBoxes: hull,
  boxes: [
    ...hull,
    ...wheels.map(
      ({ axle: [x, y, z] }) => ({ min: [x - 0.1, y - 0.32, z - 0.32], max: [x + 0.1, y + 0.32, z + 0.32] }) as const,
    ),
  ],
  wheels,
};

const WEAVE_TICKS = 180;

/**
 * Full throttle with a weave, so a car that reaches the step or the kerbs meets them at an angle and every wheel
 * loads differently. Not every model gets that far; the stage holds each only to moving.
 * The weave is a triangle wave because engines round `Math.sin` differently, and the input must not be what differs.
 */
const inputAt = (tick: number): DriveInput => ({
  throttle: 1,
  brake: 0,
  steer: 0.25 * (1 - Math.abs((((4 * tick) / WEAVE_TICKS) % 4) - 2)),
  handbrake: false,
  reverse: false,
});

/** One model on one surface: the per-step trace of the car's pose, and how far the car ended from its start. */
export interface ContactReplay {
  readonly trace: Trace[];
  readonly movedMetres: number;
}

/** Every contact model on every surface, keyed `"<model> <surface>"`. */
export function runContactReplay(
  api: Pick<RapierApi, 'World' | 'RigidBodyDesc' | 'ColliderDesc' | 'Ray' | 'JointData'>,
) {
  const replays: Record<string, ContactReplay> = {};
  for (const contact of CONTACT_MODEL_NAMES) {
    for (const surface of SURFACE_KINDS) {
      const spike = new SpikeWorld({ api, source: ground, surface });
      const start = { position: [1, (GROUND_BLOCK + 1) * BLOCK_METRES, 0], yaw: Math.PI / 2 } as const;
      spike.addCar(car, start, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
      const trace: Trace[] = [];
      for (let tick = 0; tick < STEPS; tick++) {
        spike.driveInput = inputAt(tick);
        spike.step();
        const { position, rotation } = spike.carPose()!;
        trace.push(
          fieldTrace(tick, [
            ['position', { ...position }],
            ['rotation', { ...rotation }],
          ]),
        );
      }
      const { x, z } = spike.carPose()!.position;
      spike.dispose();
      replays[`${contact} ${surface}`] = {
        trace,
        movedMetres: Math.hypot(x - start.position[0], z - start.position[2]),
      };
    }
  }
  return replays;
}
