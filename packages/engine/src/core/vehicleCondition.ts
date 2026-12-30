/**
 * What a fitted part's condition leaves it able to do (`packages/deadvox/docs/vehicles.md`, "A worn part does less").
 * Every answer for a build in good condition is nothing, so a sound build drives by the same arithmetic as before any
 * of this.
 */
import type { Registry } from './content.ts';
import type { Item } from './items.ts';
import type { VehicleCapability } from './schema.ts';

type Part = Readonly<Pick<Item, 'type' | 'condition'>>;
interface Build {
  readonly fittings: readonly {
    readonly id: string;
    readonly supportedBy: readonly string[];
    readonly item: Part;
  }[];
}

/** A part with nothing left of it does no job at all. */
export const partFailed = ({ condition }: Pick<Part, 'condition'>): boolean => condition <= 0;

/** How far a part has worn past working as new, from none to one, which a failed part always is. */
export const wearSeverity = (registry: Registry, part: Part): number => {
  if (partFailed(part)) {
    return 1;
  }
  const healthy = registry.items.get(part.type)?.vehicle?.wornEffect?.healthyCondition;
  return healthy === undefined || part.condition >= healthy ? 0 : (healthy - part.condition) / healthy;
};

/** The ids of the build's failed fittings. */
export const failedFittings = ({ fittings }: Build): ReadonlySet<string> =>
  new Set(fittings.flatMap(({ id, item }) => (partFailed(item) ? [id] : [])));

/** Changes whenever what a build's parts can do changes with their condition; empty for a sound build. */
export const conditionKey = (registry: Registry, { fittings }: Build): string =>
  fittings
    .flatMap(({ id, item }) => {
      const severity = wearSeverity(registry, item);
      return severity > 0 ? [`${id}:${severity}`] : [];
    })
    .join();

/** What an engine of `part`'s condition loses of its torque, and whether it is past running. */
export const engineWear = (
  registry: Registry,
  part: Part,
): { readonly torqueScale?: number; readonly seized?: true } => {
  if (partFailed(part)) {
    return { torqueScale: 0, seized: true };
  }
  const lost = (registry.items.get(part.type)?.vehicle?.wornEffect?.torqueLoss ?? 0) * wearSeverity(registry, part);
  return lost > 0 ? { torqueScale: 1 - lost } : {};
};

/** The highest forward gear a box of `gears` gears still takes in `part`'s condition: at least first. */
export const topGearOf = (registry: Registry, part: Part, gears: number): number =>
  Math.max(1, gears - Math.floor(wearSeverity(registry, part) * (gears - 1) + 0.5));

const RUNNING_GEAR: readonly VehicleCapability[] = ['wheel', 'track', 'sprocket', 'strut', 'axle'];

/** Whether a part with `capabilities` is among what carries the weight to the ground. */
export const isRunningGear = (capabilities: readonly VehicleCapability[]): boolean =>
  capabilities.some((capability) => RUNNING_GEAR.includes(capability));

export interface RunningGearWear {
  /** Extra rolling resistance, as a share of the load on the wheel; none on sound gear. */
  readonly drag: number;
  /** Whether a failed part keeps the drive from the wheel. */
  readonly cut: boolean;
}

/**
 * What the running gear under `fittingIds` does to the wheel: those fittings and everything they rest on, by the worst
 * part among them. A part that is not running gear, such as the chassis, adds nothing.
 */
export const runningGearWear = (
  registry: Registry,
  { fittings }: Build,
  fittingIds: readonly string[],
): RunningGearWear => {
  const at = new Map(fittings.map((fitting) => [fitting.id, fitting]));
  const seen = new Set<string>();
  const waiting = [...fittingIds];
  let [drag, cut] = [0, false];
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    const fitting = seen.has(id) ? undefined : at.get(id);
    seen.add(id);
    if (!fitting) {
      continue;
    }
    waiting.push(...fitting.supportedBy);
    const role = registry.items.get(fitting.item.type)?.vehicle;
    if (role && isRunningGear(role.capabilities)) {
      drag = Math.max(drag, (role.wornEffect?.rollingDrag ?? 0) * wearSeverity(registry, fitting.item));
      cut ||= partFailed(fitting.item);
    }
  }
  return { drag, cut };
};
