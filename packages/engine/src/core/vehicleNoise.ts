/**
 * How far a running engine carries to the dead. It is a property of the build: the engine part gives the radius, and the
 * places its silencer takes say whether it is damped.
 */
import type { Registry } from './content.ts';
import { engineOf } from './vehicleFuel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { missingForEngine } from './vehicleNeeds.ts';

/** How hard the engine works, as `DrivenState` keeps it: each from none to all of it. */
export interface EngineEffort {
  /** The share of the way from idle to the redline. */
  readonly revShare: number;
  /** The throttle. */
  readonly load: number;
}

export const IDLE_EFFORT: EngineEffort = { revShare: 0, load: 0 };

/** The key an engine's sound goes by, which tells it from every other source; see `agentHearing.ts`. */
const ENGINE_SOURCE = 'engine:';
export const engineSourceKey = (vehicleId: number): string => `${ENGINE_SOURCE}${vehicleId}`;
export const isEngineSource = (key: string): boolean => key.startsWith(ENGINE_SOURCE);

/** Instances are remade when a part comes or goes, so each build's answer is worked out once. */
const open = new WeakMap<VehicleInstance, boolean>();

/** Whether the build's engine runs with its silencing broken: a place on the way through the silencer is empty. */
export const runsOpen = (registry: Registry, vehicle: VehicleInstance): boolean => {
  let known = open.get(vehicle);
  if (known === undefined) {
    known = missingForEngine(registry, vehicle, 'silence').length > 0;
    open.set(vehicle, known);
  }
  return known;
};

/** The metres the build's running engine carries, or undefined where its engine is not heard. */
export const engineRadiusMetres = (
  registry: Registry,
  vehicle: VehicleInstance,
  { revShare, load }: EngineEffort,
): number | undefined => {
  const noise = engineOf(registry, vehicle)?.noise;
  if (!noise) {
    return undefined;
  }
  const { radiusMetres, revRise, loadRise, silencedScale = 1 } = noise;
  const damping = runsOpen(registry, vehicle) ? 1 : silencedScale;
  return radiusMetres * (1 + revRise * revShare + loadRise * load) * damping;
};
