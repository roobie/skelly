import { MathUtils } from 'three';
import type { CarModel } from './carModel.ts';
import { GRAVITY } from './vehicleFrame.ts';

const { clamp } = MathUtils;

/**
 * One engine and one body shape for every build, since no build states its own: a light car is quick and a heavy one
 * slow because the same power moves them, and no top speed is written down.
 */
const DRIVELINE = {
  /** What the tyres and the lowest gear give from rest; the engine's power takes over above it. */
  launchAccel: 5,
  powerWatts: 75_000,
  reverseTopSpeed: 4,
  dragCoefficient: 0.45,
  airDensity: 1.2,
  rollingResistance: 0.015,
} as const;

/** How a build is driven and held back, as accelerations of the whole car. */
export interface Driveline {
  /** The drive at full throttle, at `speed` in the direction it drives. */
  readonly driveAccel: (speed: number, reverse: boolean) => number;
  /** The air's pull against a car moving at `speed`, whichever way it points. */
  readonly dragDecel: (speed: number) => number;
  /** The tyres' pull on a car that carries its whole weight on the ground. */
  readonly rollingDecel: number;
}

const span = (boxes: CarModel['boxes'], axis: 0 | 1): number =>
  Math.max(...boxes.map(({ max }) => max[axis])) - Math.min(...boxes.map(({ min }) => min[axis]));

/**
 * The car's top speed is where drive meets drag and rolling resistance. Plain arithmetic only, since the contact models
 * call it on every step and must give the same bits in every engine.
 */
export const drivelineOf = ({ massKg, boxes }: Pick<CarModel, 'massKg' | 'boxes'>): Driveline => {
  const frontalArea = span(boxes, 0) * span(boxes, 1);
  const dragPerSquareSpeed = (DRIVELINE.airDensity * DRIVELINE.dragCoefficient * frontalArea) / (2 * massKg);
  const powerPerMass = DRIVELINE.powerWatts / massKg;
  const powerLimitedFrom = powerPerMass / DRIVELINE.launchAccel;
  return {
    driveAccel: (speed, reverse) => {
      const pull = speed > powerLimitedFrom ? powerPerMass / speed : DRIVELINE.launchAccel;
      return reverse ? pull * clamp(1 - speed / DRIVELINE.reverseTopSpeed, 0, 1) : pull;
    },
    dragDecel: (speed) => dragPerSquareSpeed * speed * speed,
    rollingDecel: DRIVELINE.rollingResistance * GRAVITY,
  };
};
