/**
 * What a vehicle parked in a state is missing, and how what is left has fared: a pure function of the state's row, the
 * blueprint, the world's seed and the vehicle's placement key. See `packages/deadvox/docs/vehicles.md`, "Wrecks".
 */
import { drawCondition } from './conditionDistribution.ts';
import type { Registry } from './content.ts';
import type { LiquidAmount } from './liquids.ts';
import { Rng } from './random.ts';
import type { VehicleFittingDef } from './schema/files.ts';
import type { VehicleStateDef } from './schema/items.ts';
import { fallenWith } from './vehicleBlueprint.ts';

type VehicleBlueprintDef = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;

/** What the vehicle's placement says of it by hand, all by fitting id. The draw leaves each part named here alone. */
export interface HandSet {
  readonly removed?: readonly string[] | undefined;
  readonly wear?: Readonly<Record<string, number>> | undefined;
  readonly liquids?: Readonly<Record<string, LiquidAmount>> | undefined;
  readonly charge?: Readonly<Record<string, number>> | undefined;
  readonly open?: readonly string[] | undefined;
}

export interface DrawnState {
  /** The fittings that are gone, with those the hand named. */
  readonly removed: readonly string[];
  readonly wear: Readonly<Record<string, number>>;
  readonly liquids: Readonly<Record<string, LiquidAmount>>;
  /** The share of its capacity each battery named here holds. */
  readonly charge: Readonly<Record<string, number>>;
  readonly open: readonly string[];
  /** The stowed things that are gone, each as `fitting/slot`. */
  readonly unstowed: ReadonlySet<string>;
}

export const stowedKey = (fittingId: string, slot: string): string => `${fittingId}/${slot}`;

const groupOf = (registry: Registry, state: VehicleStateDef, part: string): string | undefined => {
  const role = registry.items.get(part)?.vehicle;
  const group = role?.group ?? role?.capabilities.find((capability) => Object.hasOwn(state.groups, capability));
  return group !== undefined && Object.hasOwn(state.groups, group) ? group : undefined;
};

/** The parts the hand says something of that only a fitted part has. */
export const namedToKeep = (hand: HandSet): readonly string[] => [
  ...Object.keys(hand.wear ?? {}),
  ...Object.keys(hand.liquids ?? {}),
  ...Object.keys(hand.charge ?? {}),
  ...(hand.open ?? []),
];

/** The hand-named parts that stay on, with all they rest on, which the draw may not take either. */
const heldBy = (fittings: readonly VehicleFittingDef[], hand: HandSet): ReadonlySet<string> => {
  const byId = new Map(fittings.map((fitting) => [fitting.id, fitting]));
  const held = new Set<string>();
  const hold = (id: string): void => {
    if (!held.has(id)) {
      held.add(id);
      byId.get(id)?.supportedBy.forEach(hold);
    }
  };
  namedToKeep(hand).forEach(hold);
  return held;
};

/** Parts that go or stay together, on one number: a whole group, or a part of its own. */
export interface VehicleDrawUnit {
  readonly id: string;
  readonly group: string;
  readonly fittings: readonly string[];
}

type Unit = VehicleDrawUnit;

/**
 * Every unit the draw may still take. A group that goes together is keyed apart from the parts of their own, since a
 * group and a fitting may carry one name.
 */
const unitsOf = (
  registry: Registry,
  state: VehicleStateDef,
  fittings: readonly VehicleFittingDef[],
  hand: HandSet,
): readonly Unit[] => {
  const held = heldBy(fittings, hand);
  const gone = fallenWith(fittings, hand.removed ?? []);
  const grouped = fittings.flatMap(({ id, part }) => {
    const group = groupOf(registry, state, part);
    return group === undefined || gone.has(id) ? [] : [{ id, group }];
  });
  const units = new Map<string, Unit & { fittings: string[] }>();
  for (const { id, group } of grouped) {
    const together = state.groups[group]!.together === true;
    const key = together ? `group:${group}` : `fitting:${id}`;
    const found = units.get(key) ?? { id: together ? group : id, group, fittings: [] };
    found.fittings.push(id);
    units.set(key, found);
  }
  return [...units.values()].filter((unit) => !unit.fittings.some((id) => held.has(id)));
};

/**
 * Whether the hand has already taken what a draw must take: a part of a group `state` must take, or every part of one
 * that goes together, so one wheel off by hand does not spare the other three.
 */
const handTakesOne = (
  registry: Registry,
  state: VehicleStateDef,
  fittings: readonly VehicleFittingDef[],
  hand: HandSet,
): boolean => {
  const gone = fallenWith(fittings, hand.removed ?? []);
  const went = ({ id }: VehicleFittingDef) => gone.has(id);
  return state.mustTake.some((group) => {
    const parts = fittings.filter(({ part }) => groupOf(registry, state, part) === group);
    return state.groups[group]?.together ? parts.length > 0 && parts.every(went) : parts.some(went);
  });
};

/** Draw-eligibility summary shared by static reachability without duplicating wreck unit grouping rules. */
export const vehicleStateDrawInfo = (
  registry: Registry,
  state: VehicleStateDef,
  blueprint: VehicleBlueprintDef,
  hand: HandSet,
): {
  readonly units: readonly VehicleDrawUnit[];
  readonly goneByHand: boolean;
  readonly named: ReadonlySet<string>;
} => ({
  units: unitsOf(registry, state, blueprint.fittings, hand),
  goneByHand: handTakesOne(registry, state, blueprint.fittings, hand),
  named: new Set(namedToKeep(hand)),
});

/** Whether the hand keeps everything the state must take, so no draw can give the vehicle it asks for. */
export const keepsAllItMustLose = (
  registry: Registry,
  state: VehicleStateDef,
  blueprint: VehicleBlueprintDef,
  hand: HandSet,
): boolean =>
  !(
    handTakesOne(registry, state, blueprint.fittings, hand) ||
    unitsOf(registry, state, blueprint.fittings, hand).some(({ group }) => state.mustTake.includes(group))
  );

/**
 * All that any draw could take at once: each unit whose group has a chance, what the hand took, and all that rests on
 * those.
 */
export const mostItCouldLose = (
  registry: Registry,
  state: VehicleStateDef,
  blueprint: VehicleBlueprintDef,
  hand: HandSet,
): ReadonlySet<string> =>
  fallenWith(blueprint.fittings, [
    ...(hand.removed ?? []),
    ...unitsOf(registry, state, blueprint.fittings, hand)
      .filter(({ group }) => state.groups[group]!.gone > 0)
      .flatMap(({ fittings }) => fittings),
  ]);

/**
 * What every draw takes, so no vehicle parked in the state has it: a part of a group sure to be gone, the only thing
 * the state must take, what the hand took, and all that rests on those.
 */
export const surelyGone = (
  registry: Registry,
  state: VehicleStateDef,
  blueprint: VehicleBlueprintDef,
  hand: HandSet,
): ReadonlySet<string> => {
  const units = unitsOf(registry, state, blueprint.fittings, hand);
  const musts = units.filter(({ group }) => state.mustTake.includes(group));
  const forced = musts.length === 1 && !handTakesOne(registry, state, blueprint.fittings, hand) ? musts : [];
  return fallenWith(blueprint.fittings, [
    ...(hand.removed ?? []),
    ...units.filter(({ group }) => state.groups[group]!.gone >= 1).flatMap(({ fittings }) => fittings),
    ...forced.flatMap(({ fittings }) => fittings),
  ]);
};

interface Draw {
  /** The number in [0, 1) that is this vehicle's and this purpose's alone, whatever other parts it has. */
  readonly stream: (purpose: string, id: string) => Rng;
}

const drawsOf = (seed: number, placementKey: string): Draw => ({
  stream: (purpose, id) => Rng.stream(seed, JSON.stringify(['vehicleState', placementKey, purpose, id])),
});

/** A chance moved by one vehicle's severity, so that over all severities it keeps its mean. */
const moved = (chance: number, swing: number, severity: number): number =>
  chance + Math.min(chance, 1 - chance) * swing * (2 * severity - 1);

const takenUnits = (state: VehicleStateDef, units: readonly Unit[], goneByHand: boolean, { stream }: Draw) => {
  const severity = stream('severity', '').next();
  const drawn = units.map((unit) => {
    const purpose = state.groups[unit.group]!.together ? 'group' : 'part';
    const chance = moved(state.groups[unit.group]!.gone, state.severitySwing, severity);
    return { unit, miss: stream(purpose, unit.id).next() - chance };
  });
  const taken = drawn.filter(({ miss }) => miss < 0);
  const must = ({ unit }: { unit: Unit }) => state.mustTake.includes(unit.group);
  if (!(goneByHand || taken.some(must))) {
    let nearest: (typeof drawn)[number] | undefined;
    for (const candidate of drawn.filter(must)) {
      // Equal misses go to the unit first by its authored name, a group's or a fitting's, however the parts are listed.
      const closer =
        nearest === undefined ||
        candidate.miss < nearest.miss ||
        (candidate.miss === nearest.miss && candidate.unit.id < nearest.unit.id);
      nearest = closer ? candidate : nearest;
    }
    if (nearest) {
      taken.push(nearest);
    }
  }
  return taken.flatMap(({ unit }) => unit.fittings);
};

export const drawVehicleState = (
  registry: Registry,
  {
    state,
    blueprint,
    placementKey,
    hand,
  }: { state: VehicleStateDef; blueprint: VehicleBlueprintDef; placementKey: string; hand: HandSet },
  seed: number,
): DrawnState => {
  const draws = drawsOf(seed, placementKey);
  const { fittings } = blueprint;
  const group = (fitting: VehicleFittingDef) => groupOf(registry, state, fitting.part);
  const goneByHand = handTakesOne(registry, state, fittings, hand);
  const taken = takenUnits(state, unitsOf(registry, state, fittings, hand), goneByHand, draws);
  const gone = fallenWith(fittings, [...(hand.removed ?? []), ...taken]);

  const goneGroups = new Set(fittings.filter(({ id }) => gone.has(id)).flatMap((fitting) => group(fitting) ?? []));
  const named = new Set(namedToKeep(hand));
  const left = fittings.filter(({ id }) => !(gone.has(id) || named.has(id)));

  // Whoever took what lay behind a cover left it open.
  const bared = new Set(fittings.flatMap(({ id, behind }) => (behind !== undefined && gone.has(id) ? [behind] : [])));
  const open = left.flatMap((fitting) => {
    const rule = state.groups[group(fitting) ?? ''];
    if (!(rule && registry.items.get(fitting.part)?.vehicle?.opening)) {
      return [];
    }
    const lifted = bared.has(fitting.id) || rule.openWhenGone?.some((other) => goneGroups.has(other));
    return lifted || draws.stream('open', fitting.id).next() < (rule.standsOpen ?? 0) ? [fitting.id] : [];
  });

  const wear = left.flatMap(({ id }) => {
    const rng = draws.stream('wear', id);
    const { mean, spread } = rng.next() < state.damaged.share ? state.damaged : state.condition;
    const worn = 1 - drawCondition(mean, spread, rng);
    return worn > 0 ? [[id, Math.min(worn, 1)] as const] : [];
  });

  const fuel = fittings
    .map(({ part }) => registry.items.get(part)?.vehicle?.engine?.fuel)
    .find((found) => found !== undefined);
  const liquids = left.flatMap(({ id, part }) => {
    const vessel = registry.items.get(part)?.vessel;
    const tank = registry.items.get(part)?.vehicle?.capabilities.includes('fuel');
    if (!(fuel && tank && vessel)) {
      return [];
    }
    const rng = draws.stream('fuel', id);
    const volumeMicrolitres =
      rng.next() < state.fuel.dry ? 0 : Math.floor(rng.next() * state.fuel.most * vessel.capacityMicrolitres);
    return volumeMicrolitres > 0 ? [[id, { liquid: fuel, volumeMicrolitres }] as const] : [];
  });

  const charge = left.flatMap(({ id, part }) => {
    if (!registry.items.get(part)?.vehicle?.capabilities.includes('battery')) {
      return [];
    }
    const rng = draws.stream('charge', id);
    return [[id, rng.next() < state.battery.flat ? 0 : rng.next() * state.battery.most] as const];
  });

  const unstowed = new Set(
    left.flatMap(({ id, stowed = {} }) =>
      Object.keys(stowed)
        .filter((slot) => draws.stream('kit', stowedKey(id, slot)).next() >= state.kit)
        .map((slot) => stowedKey(id, slot)),
    ),
  );

  return {
    removed: fittings.filter(({ id }) => gone.has(id)).map(({ id }) => id),
    wear: { ...Object.fromEntries(wear), ...hand.wear },
    liquids: { ...Object.fromEntries(liquids), ...hand.liquids },
    charge: { ...Object.fromEntries(charge), ...hand.charge },
    open: [...(hand.open ?? []), ...open],
    unstowed,
  };
};
