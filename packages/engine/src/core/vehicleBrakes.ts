/**
 * What holds each wheel back, read from the parts that carry `vehicle.brake`. A brake is a torque its part can hold,
 * not a deceleration: the same brakes stop a laden build later than an empty one, and the handbrake reaches only the
 * wheels of the part that has one. A contact model turns the torques into what each tyre does; this is free of Rapier
 * and uses only exactly rounded arithmetic (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */
import type { PlacedFitting } from './vehicleBlueprint.ts';

/** The most torque one wheel's brakes hold it back with, in newton metres. */
export interface WheelBrake {
  /** With the brake pedal fully down. */
  readonly pedal: number;
  /** With the handbrake on; 0 for a wheel no handbrake reaches. */
  readonly handbrake: number;
}

type Fitting = Pick<PlacedFitting, 'id' | 'supportedBy' | 'brake'>;

/**
 * Each wheel's brakes. `turning` names, per wheel, the fitting that turns with it: itself, or for a wheel or a belt
 * station of a track, the track, which a brake on its sprocket holds as one band. A brake works at the hub, so it holds
 * what rests on its part itself and nothing further down the chain: a braked axle that carries braked struts does not
 * brake their wheels twice. A part's brake is shared evenly among the wheels it holds; a track's band turns as one, so
 * the shares of its wheels add up again on it (`packages/engine/src/core/vehicleWheel.ts`, `BandForces`). A wheel
 * `works` refuses loses its own share alone: the others keep theirs.
 */
export const brakesOf = (
  placed: readonly Fitting[],
  turning: readonly (string | undefined)[],
  works: (brakedBy: string, wheel: string) => boolean = () => true,
): WheelBrake[] => {
  const supports = new Map(placed.map(({ id, supportedBy }) => [id, supportedBy]));
  const brakes = turning.map(() => ({ pedal: 0, handbrake: 0 }));
  for (const { id, brake } of placed) {
    if (!brake) {
      continue;
    }
    const held = turning.flatMap((fitting, index) =>
      fitting !== undefined && supports.get(fitting)?.includes(id) ? [index] : [],
    );
    for (const index of held.filter((at) => works(id, turning[at]!))) {
      brakes[index]!.pedal += brake.torqueNewtonMetres / held.length;
      brakes[index]!.handbrake += (brake.handbrakeNewtonMetres ?? 0) / held.length;
    }
  }
  return brakes;
};

/**
 * The torque a wheel's brakes hold it back with for what the driver asks: the pedal presses them as far as it is down,
 * the handbrake fully, and both work the same brake, so the harder of the two holds.
 */
export const brakeTorque = (brake: WheelBrake, pedal: number, handbrake: boolean): number =>
  Math.max(pedal * brake.pedal, handbrake ? brake.handbrake : 0);
