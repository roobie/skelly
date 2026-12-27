/** The parts of a build that move with what its driver does and what the car does: how they are found and posed. */

import type { Registry } from '@skelly/engine/content';
import {
  type DriveInput,
  PEDAL_CONTROLS,
  type PedalControl,
  type PlacedFitting,
  placedFittings,
  type VehicleInstance,
} from '@skelly/engine/vehicles';
import { type Indication, indicatedClock, type QUANTITY_UNITS, type Quantity } from '@skelly/motion/indication';
import { stopClock } from '@skelly/motion/motion';

/** @internal Exported for tests with a mix of fixed controls and unrelated turns. */
export const steeringWheelsOf = (placed: readonly Pick<PlacedFitting, 'id' | 'capabilities' | 'motion'>[]) =>
  placed.flatMap(({ id, capabilities, motion }) => {
    const turn = motion?.stages[0];
    return capabilities.includes('steering_control') && turn?.kind === 'turn' ? [{ fittingId: id, turn }] : [];
  });

/**
 * The pedals of a build, each with the control it works and its clock at rest and floored.
 * @internal Exported for tests with a mix of pedals and other moving parts.
 */
export const pedalsOf = (placed: readonly Pick<PlacedFitting, 'id' | 'capabilities' | 'motion'>[]) =>
  placed.flatMap(({ id, capabilities, motion }) => {
    const control = PEDAL_CONTROLS.find((pedal) => capabilities.includes(pedal));
    return control && motion
      ? [{ fittingId: id, motion, control, rest: stopClock(motion, 'rest'), pressed: stopClock(motion, 'pressed') }]
      : [];
  });

/** How far each pedal is down, from 0 released to 1 floored. */
export interface PedalReading {
  readonly clutch: number;
  readonly brake: number;
  readonly throttle: number;
}

/**
 * The pedals as the driver's `input` and the drive's `clutchEngagement` leave them. The clutch works itself, so its
 * pedal shows how far the drive has the clutch out.
 */
export const pedalReadingOf = ({ brake, throttle }: DriveInput, clutchEngagement: number): PedalReading => ({
  clutch: 1 - clutchEngagement,
  brake,
  throttle,
});

/** How far `pedals` has the pedal of `control` down. */
const pressing = (control: PedalControl, pedals: PedalReading): number => {
  switch (control) {
    case 'brake_control':
      return pedals.brake;
    case 'throttle_control':
      return pedals.throttle;
    case 'clutch_control':
      return pedals.clutch;
    default: {
      const unhandled: never = control;
      throw new Error(`No pedal reading for ${String(unhandled)}`);
    }
  }
};

/** The clock that poses `pedal` as far down as `pedals` has it, beyond neither end of its travel. */
export const pedalClock = ({ control, rest, pressed }: CabModel['pedals'][number], pedals: PedalReading): number =>
  rest + Math.min(1, Math.max(0, pressing(control, pedals))) * (pressed - rest);

/** What the car shows on its gauges: speed in metres a second, and the fuel as the share of its tanks that is full. */
export type GaugeReading = { readonly [Q in Quantity]: number };

/** Each quantity's dial units from the unit `GaugeReading` holds it in. */
const DIAL_UNITS: { readonly [Q in Quantity]: Readonly<Record<(typeof QUANTITY_UNITS)[Q][number], number>> } = {
  speed: { 'km/h': 3.6 },
  // biome-ignore lint/style/useNamingConvention: the released quantity's name.
  fuel_level: { full: 1 },
};

/** How many of the unit `indicates` is printed in make one of its quantity's SI unit. */
const dialPerSi = ({ quantity, unit }: Indication): number => {
  const perSi = (DIAL_UNITS[quantity] as Readonly<Record<string, number>>)[unit];
  if (perSi === undefined) {
    throw new Error(`No dial unit ${unit} for ${quantity}, which validation requires`);
  }
  return perSi;
};

/**
 * The parts of a build that show a value, picked by what they show and not by which part they are.
 * @internal Exported for tests.
 */
export const gaugesOf = (placed: readonly Pick<PlacedFitting, 'id' | 'motion' | 'indicates'>[]) =>
  placed.flatMap(({ id, motion, indicates }) =>
    motion && indicates ? [{ fittingId: id, motion, indicates, perSi: dialPerSi(indicates) }] : [],
  );

/** The clock that stands `gauge` at what `reading` says of its quantity, converted to the unit its dial is printed in. */
export const gaugeClock = ({ indicates, perSi }: CabModel['gauges'][number], reading: GaugeReading): number =>
  indicatedClock(indicates, reading[indicates.quantity] * perSi);

/** A build's moving cab parts. */
export interface CabModel {
  readonly steeringWheels: ReturnType<typeof steeringWheelsOf>;
  readonly pedals: ReturnType<typeof pedalsOf>;
  /** Its needles and whatever else moves to show a value. */
  readonly gauges: ReturnType<typeof gaugesOf>;
}

export const cabModelOf = (registry: Registry, vehicle: VehicleInstance): CabModel => {
  const placed = placedFittings(registry, vehicle);
  return { steeringWheels: steeringWheelsOf(placed), pedals: pedalsOf(placed), gauges: gaugesOf(placed) };
};
