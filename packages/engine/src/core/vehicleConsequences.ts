/**
 * What each fitted part's condition costs its build, named by the job it falls short of, for a screen to word
 * (`packages/deadvox/docs/vehicles.md`, "A worn part does less").
 */
import type { Registry } from './content.ts';
import { driveFittingOf } from './vehicleBlueprint.ts';
import { isRunningGear, partFailed, topGearOf, wearSeverity } from './vehicleCondition.ts';
import { carriesDrive } from './vehicleDriveline.ts';
import { engineFitting, fuelTanksOf } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { failedForControl, failedForEngine } from './vehicleNeeds.ts';

/** A job a failed part that passes drive, brakes or steers no longer does. */
export type LostJob = 'drive' | 'brakes' | 'steering';

export type PartConsequence =
  /** An engine that gives less than it did. */
  | { readonly kind: 'reducedPower' | 'drag' | 'noStart' | 'noCharge' | 'failed' }
  | { readonly kind: 'lost'; readonly jobs: readonly LostJob[] }
  /** A box that takes no forward gear above `top`. */
  | { readonly kind: 'gears'; readonly top: number };

type Fitting = VehicleInstance['fittings'][number];

/** Whether the drive or the weight passes through the fitted part, so that without it no drive gets past. */
const passesDrive = (registry: Registry, { item, ...fitting }: Fitting): boolean =>
  isRunningGear(registry.items.get(item.type)!.vehicle!.capabilities) ||
  carriesDrive(driveFittingOf(registry, { ...fitting, part: item.type }));

/** What wear costs a fitting whose part is no engine and provides no job the engine or the controls name. */
const ownConsequence = (registry: Registry, fitting: Fitting, tank: boolean): PartConsequence | undefined => {
  const { capabilities, gearbox, wornEffect } = registry.items.get(fitting.item.type)!.vehicle!;
  const failed = partFailed(fitting.item);
  if (gearbox) {
    const top = topGearOf(registry, fitting.item, gearbox.ratios.length);
    if (top < gearbox.ratios.length) {
      return { kind: 'gears', top };
    }
  }
  if (isRunningGear(capabilities) && wornEffect?.rollingDrag) {
    return { kind: 'drag' };
  }
  return failed && (capabilities.includes('battery') || tank) ? { kind: 'failed' } : undefined;
};

/** The consequence on each fitting that has one; a part with no job to fall short of has none. */
export const partConsequences = (
  registry: Registry,
  vehicle: VehicleInstance,
): ReadonlyMap<string, PartConsequence> => {
  const engine = engineFitting(registry, vehicle)?.item;
  const tanks = new Set(fuelTanksOf(registry, vehicle).map(({ id }) => id));
  const control = failedForControl(registry, vehicle);
  const jobs = [
    ['noStart', [...failedForEngine(registry, vehicle, 'start'), ...failedForEngine(registry, vehicle, 'run')]],
    ['noCharge', failedForEngine(registry, vehicle, 'charge')],
  ] as const;
  const lostBy = (fitting: Fitting): LostJob[] => {
    const lost: (LostJob | false)[] = [
      partFailed(fitting.item) && passesDrive(registry, fitting) && 'drive',
      control.brakes.includes(fitting.id) && 'brakes',
      control.steering.includes(fitting.id) && 'steering',
    ];
    return lost.filter((job) => job !== false);
  };
  const of = (fitting: Fitting): PartConsequence | undefined => {
    if (fitting.item === engine) {
      return { kind: partFailed(fitting.item) ? 'failed' : 'reducedPower' };
    }
    const engineJob = jobs.find(([, ids]) => ids.includes(fitting.id));
    if (engineJob) {
      return { kind: engineJob[0] };
    }
    const lost = lostBy(fitting);
    return lost.length > 0 ? { kind: 'lost', jobs: lost } : ownConsequence(registry, fitting, tanks.has(fitting.id));
  };
  return new Map(
    vehicle.fittings.flatMap((fitting) => {
      const consequence = wearSeverity(registry, fitting.item) > 0 ? of(fitting) : undefined;
      return consequence ? [[fitting.id, consequence] as const] : [];
    }),
  );
};
