import type { Registry } from '@skelly/engine/content';
import type { VehicleVoices } from '@skelly/engine/sound';
import {
  type CarModel,
  carModelOf,
  type DriveInput,
  fuelLevel,
  fuelTanksOf,
  type ParkedPlacement,
  parkedPlacementOf,
  type VehicleInstance,
  type WheelPose,
} from '@skelly/engine/vehicles';
import type { VehicleCarry } from '../render/vehicles.ts';
import { type CabModel, cabModelOf, pedalReadingOf } from './cab.ts';
import { carryOf } from './carDrawing.ts';
import type { Placement } from './poseTrail.ts';
import { voicesOfCar } from './soundState.ts';

/** What a car shows of its driver and its motion on one drawn frame. */
export interface CarShows {
  readonly wheels: readonly WheelPose[];
  /** The steering applied, from -1 to 1. */
  readonly steer: number;
  readonly input: DriveInput;
  readonly clutchEngagement: number;
  /** What the speedometer shows, in metres a second. */
  readonly speed: number;
}

/** What drawing and sounding one build reads off it, read once: a changed build is another instance. */
export interface DrawnCar {
  readonly vehicle: VehicleInstance;
  readonly parked: ParkedPlacement;
  readonly model: CarModel;
  readonly cab: CabModel;
  readonly voices: VehicleVoices;
  /** How to draw the parked build at `drawn`; the value is reused, so it holds only until the next call. */
  readonly carryAt: (drawn: Placement, shows: CarShows) => VehicleCarry;
}

export const readDrawnCar = (registry: Registry, vehicle: VehicleInstance, blockSize: number): DrawnCar => {
  const model = carModelOf(registry, vehicle);
  const parked = parkedPlacementOf(vehicle, blockSize);
  const cab = cabModelOf(registry, vehicle);
  const carry = carryOf(parked, { ...model, ...cab });
  // A burn changes what a tank holds in place, so the tanks are read once and their contents on every frame.
  const tanks = fuelTanksOf(registry, vehicle);
  return {
    vehicle,
    parked,
    model,
    cab,
    voices: voicesOfCar(registry, vehicle, model),
    carryAt: (drawn, { wheels, steer, input, clutchEngagement, speed }) =>
      carry(drawn, wheels, {
        steer,
        pedals: pedalReadingOf(input, clutchEngagement),
        // biome-ignore lint/style/useNamingConvention: the released quantity's name.
        gauges: { speed, fuel_level: fuelLevel(registry, tanks) },
      }),
  };
};
