import type { TractionWorld } from '@skelly/engine/vehicles';
import type { CarModel } from './carModel.ts';
import { GRAVITY } from './vehicleFrame.ts';

/**
 * One body shape for every build, since no build states its own: a big car is held back more by the air than a small one.
 * What drives the car is the build's own engine and gearbox (`packages/engine/src/core/vehicleDriveline.ts`).
 */
const RESISTANCE = {
  dragCoefficient: 0.45,
  airDensity: 1.2,
  rollingResistance: 0.015,
} as const;

/**
 * What holds every build back on the bench, as the drive's prediction reads it (`tractionOf`).
 *
 * @internal Exported for tests, which hold the contact models to the prediction.
 */
export const TRACTION_WORLD: TractionWorld = { gravity: GRAVITY, rollingResistance: RESISTANCE.rollingResistance };

/** How a build is held back, as accelerations of the whole car. */
export interface Driveline {
  /** The air's pull against a car moving at `speed`, whichever way it points. */
  readonly dragDecel: (speed: number) => number;
  /** The tyres' pull on a car that carries its whole weight on the ground. */
  readonly rollingDecel: number;
}

const span = (boxes: CarModel['boxes'], axis: 0 | 1): number =>
  Math.max(...boxes.map(({ max }) => max[axis])) - Math.min(...boxes.map(({ min }) => min[axis]));

/**
 * What holds the car back; the top speed is where the engine's pull meets it. Plain arithmetic only, since the contact
 * models call it on every step and must give the same bits in every engine.
 */
export const drivelineOf = ({ massKg, boxes }: Pick<CarModel, 'massKg' | 'boxes'>): Driveline => {
  const frontalArea = span(boxes, 0) * span(boxes, 1);
  const dragPerSquareSpeed = (RESISTANCE.airDensity * RESISTANCE.dragCoefficient * frontalArea) / (2 * massKg);
  return {
    dragDecel: (speed) => dragPerSquareSpeed * speed * speed,
    rollingDecel: RESISTANCE.rollingResistance * GRAVITY,
  };
};
