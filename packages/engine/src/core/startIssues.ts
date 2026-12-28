import { buildingSource, placementOf } from './authoredPlacement.ts';
import { claimed } from './capabilities.ts';
import { startReservationIssues } from './cityPlan.ts';
import { compoundTargetIssues } from './composeLayout.ts';
import type { ElementPath, Registry } from './content.ts';
import { setInitialFill } from './fill.ts';
import { GENERATED_SITES } from './generatedSites.ts';
import { Inventory } from './inventory.ts';
import { type Item, ItemFactory, setInitialCylinder, setInitialTube } from './items.ts';
import { toggleLight } from './lights.ts';
import { knownItemSlot, magazineContentsReason } from './magazine.ts';
import { assertPaperMapItem } from './paperMap.ts';
import { startFixedLootIssues } from './scenarioComposition.ts';
import { scenarioStartIssues } from './scenarioStart.ts';
import {
  type PersonalStartDef,
  type StartDef,
  type StartKitEntry,
  type StartRowList,
  startRowKey,
} from './schema/starts.ts';
import type { ScenarioDef } from './schema.ts';
import { hasSwitch, placedPowerDevices } from './sitePower.ts';
import {
  assembleStartKit,
  assertStartKitQuantity,
  DEBUG_START_KIT_ID,
  debugStartKitFor,
  placeEntry,
  startKitOrder,
} from './startState.ts';
import { wornOccupancyIssue, wornSlotOf } from './wornState.ts';

interface StartIssue {
  section?: 'starts' | 'items';
  id: string;
  /** A keyed row's issue is addressed by the row, since a patch may have added it from another file. */
  path: string | ElementPath;
  message: string;
}

type Fail = (path: string | ElementPath, message: string) => void;
type FailExternal = (itemId: string, message: string) => void;

/** Reports at a path within one keyed row of the start. */
const rowFail =
  (fail: Fail, list: StartRowList, element: string) =>
  (path: string, message: string): void =>
    fail({ list, element, path }, message);

const destinationIssues = (
  registry: Registry,
  entry: StartKitEntry,
  { parents, hands }: { parents: ReadonlyMap<string, StartKitEntry>; hands: Set<string> },
  fail: (path: string, message: string) => void,
): void => {
  const { destination } = entry;
  if (destination.kind === 'hand') {
    if (hands.has(destination.role)) {
      fail('.destination.role', `hand "${destination.role}" is already assigned`);
    }
    hands.add(destination.role);
  } else if (destination.kind === 'pocket' || destination.kind === 'slot') {
    const parent = parents.get(destination.parent);
    if (!parent) {
      fail('.destination.parent', `missing parent "${destination.parent}"`);
      return;
    }
    const def = registry.items.get(parent.item);
    if (destination.kind === 'pocket' && !def?.container?.pockets[destination.pocket]) {
      fail('.destination.pocket', `parent "${destination.parent}" has no such pocket`);
    }
    if (destination.kind === 'slot' && !knownItemSlot(registry, parent.item, destination.slot)) {
      fail('.destination.slot', `parent "${destination.parent}" has no such certified slot`);
    }
  }
};

const emptySlotIssues = (registry: Registry, entry: StartKitEntry, fail: (path: string, message: string) => void) => {
  for (const slot of entry.emptySlots ?? []) {
    if (!knownItemSlot(registry, entry.item, slot)) {
      fail('.emptySlots', `"${entry.item}" has no certified slot "${slot}"`);
    }
  }
};

const litIssue = (registry: Registry, entry: StartKitEntry, item: Item, fail: (message: string) => void): void => {
  if (!entry.lit) {
    return;
  }
  try {
    const refusal = toggleLight(registry, item, 0);
    if (refusal !== undefined) {
      fail(refusal);
    }
  } catch (error) {
    fail(String(error));
  }
};

type RowFail = (path: string, message: string) => void;

/** Checks one kit row on its own, before any of the kit is assembled. */
const validKitCount = (
  registry: Registry,
  entry: StartKitEntry,
  kit: { parents: ReadonlyMap<string, StartKitEntry>; parentIds: ReadonlySet<string> },
  fail: RowFail,
): boolean => {
  const { parents, parentIds } = kit;
  const parent = entry.destination.kind === 'pocket' ? parents.get(entry.destination.parent) : undefined;
  const stockpile = parent !== undefined && registry.items.get(parent.item)?.container?.stockpile === true;
  try {
    assertStartKitQuantity(registry, entry, parentIds.has(entry.id), stockpile);
    return true;
  } catch (error) {
    fail('.count', String(error));
    return false;
  }
};

const kitRowIssues = (
  registry: Registry,
  entry: StartKitEntry,
  kit: { parents: ReadonlyMap<string, StartKitEntry>; hands: Set<string>; parentIds: ReadonlySet<string> },
  fail: RowFail,
): void => {
  const def = registry.items.get(entry.item);
  if (!def) {
    fail('.item', `no item "${entry.item}"`);
    return;
  }
  try {
    assertPaperMapItem(def, entry.count ?? 1, entry.paperMap);
  } catch (error) {
    fail('.paperMap', String(error));
    return;
  }
  if (!validKitCount(registry, entry, kit, fail)) {
    return;
  }
  if (entry.cartridges !== undefined) {
    const reason = magazineContentsReason(registry, entry.item, entry.cartridges);
    if (reason) {
      fail('.cartridges', reason);
    }
  }
  initialStateIssues(registry, entry, fail);
  destinationIssues(registry, entry, kit, fail);
  emptySlotIssues(registry, entry, fail);
};

/** Each authored starting state is applied to a fresh item through the owner that applies it at the start. */
const initialStateIssues = (registry: Registry, entry: StartKitEntry, fail: RowFail): void => {
  const { tube, cylinder, fill } = entry;
  const appliers: [string, ((item: Item) => void) | undefined][] = [
    ['.tube', tube && ((item) => setInitialTube(registry, item, tube))],
    ['.cylinder', cylinder && ((item) => setInitialCylinder(registry, item, cylinder))],
    ['.fill', fill === undefined ? undefined : (item) => setInitialFill(registry, item, fill)],
  ];
  for (const [path, apply] of appliers) {
    if (!apply) {
      continue;
    }
    try {
      apply(new ItemFactory().create(registry, entry.item, entry.count));
    } catch (error) {
      fail(path, String(error));
    }
  }
};

/** Lighting and worn slots can only be judged on the assembled items, fittings included. */
const assembledKitIssues = (
  registry: Registry,
  ordered: readonly StartKitEntry[],
  items: ReadonlyMap<string, Item[]>,
  failRow: (entry: StartKitEntry) => RowFail,
): void => {
  const worn = new Set<string>();
  for (const entry of ordered) {
    const item = items.get(entry.id)![0]!;
    const fail = failRow(entry);
    litIssue(registry, entry, item, (message) => fail('.lit', message));
    if (entry.destination.kind !== 'worn') {
      continue;
    }
    const slot = wornSlotOf(registry, item);
    const reason = slot === undefined ? 'item has no worn destination' : wornOccupancyIssue(registry, slot, item);
    if (reason) {
      fail('.destination', reason);
    } else if (slot !== undefined) {
      if (worn.has(slot)) {
        fail('.destination', `worn slot "${slot}" is already assigned`);
      }
      worn.add(slot);
    }
  }
};

const createExternalKitItems = (
  inventory: Inventory,
  externalParents: ReadonlyMap<string, StartKitEntry>,
  failExternal: FailExternal,
): Map<string, Item> | undefined => {
  const externalItems = new Map<string, Item>();
  for (const [id, entry] of externalParents) {
    try {
      externalItems.set(id, inventory.create(entry.item));
    } catch (error) {
      failExternal(entry.item, error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }
  return externalItems;
};

const placeAssembledKit = (
  inventory: Inventory,
  entries: readonly StartKitEntry[],
  items: ReadonlyMap<string, Item[]>,
  failEntry: (entry: StartKitEntry, message: string) => void,
): void => {
  for (const entry of entries) {
    try {
      for (const item of items.get(entry.id)!) {
        placeEntry(inventory, entry, item, items);
      }
    } catch (error) {
      failEntry(entry, `kit entry "${entry.id}": ${String(error)}`);
      return;
    }
  }
};

const kitIssues = (registry: Registry, start: PersonalStartDef, fail: Fail, failExternal: FailExternal): void => {
  const failRow = (entry: StartKitEntry) => rowFail(fail, 'kit', entry.id);
  const externalParents = new Map<string, StartKitEntry>();
  const debugKit = debugStartKitFor(registry, start);
  if (debugKit !== undefined) {
    externalParents.set(DEBUG_START_KIT_ID, {
      id: DEBUG_START_KIT_ID,
      item: debugKit.id,
      destination: { kind: 'worn' },
    });
  }
  for (const entry of start.kit.filter(({ id }) => id === DEBUG_START_KIT_ID)) {
    failRow(entry)('.id', `"${DEBUG_START_KIT_ID}" is reserved for the automatic debug kit`);
  }
  const ordered = startKitOrder(
    start.kit,
    (entry, suffix, message) => failRow(entry)(suffix, message),
    new Set(externalParents.keys()),
  );
  if (!ordered) {
    return;
  }
  const kit = {
    parents: new Map<string, StartKitEntry>([
      ...start.kit.map((entry) => [entry.id, entry] as const),
      ...externalParents,
    ]),
    hands: new Set<string>(),
    parentIds: new Set(
      start.kit.flatMap(({ destination }) =>
        destination.kind === 'pocket' || destination.kind === 'slot' ? [destination.parent] : [],
      ),
    ),
  };
  let valid = true;
  for (const entry of start.kit) {
    kitRowIssues(registry, entry, kit, (path, message) => {
      valid = false;
      failRow(entry)(path, message);
    });
  }
  if (!valid) {
    return;
  }
  const inventory = new Inventory(registry);
  const externalItems = createExternalKitItems(inventory, externalParents, failExternal);
  if (!externalItems) {
    return;
  }
  const items = assembleStartKit(
    inventory,
    ordered,
    (entry, reason) => failRow(entry)('.destination', String(reason)),
    externalItems,
  );
  if (!items) {
    return;
  }
  assembledKitIssues(registry, ordered, items, (entry) => (path, message) => {
    valid = false;
    failRow(entry)(path, message);
  });
  if (!valid) {
    return;
  }
  placeAssembledKit(inventory, [...externalParents.values(), ...ordered], items, (entry, message) => {
    if (externalParents.has(entry.id)) {
      failExternal(entry.item, message);
    } else {
      failRow(entry)('.destination', message);
    }
  });
};

/** Granted abilities and pools must exist, and a level must be one the ability reaches. */
const magicIssues = (registry: Registry, start: PersonalStartDef, fail: Fail): void => {
  for (const { ability, level } of start.abilities) {
    const def = registry.abilities.get(ability);
    const failRow = rowFail(fail, 'abilities', ability);
    if (!def) {
      failRow('.ability', `no ability "${ability}"`);
    } else if (level > def.progression.maximumLevel) {
      failRow('.level', `ability "${ability}" stops at level ${def.progression.maximumLevel}`);
    }
  }
  for (const { pool } of start.pools) {
    if (!registry.pools.has(pool)) {
      rowFail(fail, 'pools', pool)('.pool', `no pool "${pool}"`);
    }
  }
};

/** A start in a seat names a vehicle its own layout parks. */
const startSeatIssues = (registry: Registry, start: StartDef, fail: (path: string, message: string) => void): void => {
  const { startSeat, site } = start;
  if (startSeat && !registry.layouts.get(site)?.vehicles?.some(({ placementKey }) => placementKey === startSeat)) {
    fail('.startSeat', `layout "${site}" parks no vehicle "${startSeat}"`);
  }
};

/** A composed scenario names no start, so each start on it brings and answers for its own placement. */
const placementIssues = (
  registry: Registry,
  start: StartDef,
  scenario: ScenarioDef | undefined,
  fail: (path: string, message: string) => void,
): void => {
  const { placement } = start;
  if (scenario?.kind !== 'assembledCity' || !scenario.composition) {
    if (placement) {
      fail(
        '.placement',
        `site "${start.site}" does not define a city composition, so a start there takes no placement`,
      );
    }
    return;
  }
  if (!placement) {
    fail('.placement', `composed scenario "${scenario.id}" needs a placement on each of its starts`);
    return;
  }
  for (const [path, message] of [
    ...scenarioStartIssues(registry, scenario, placement),
    ...startReservationIssues(registry, scenario, placement),
    ...startFixedLootIssues(registry, scenario, placement),
  ]) {
    fail(path, message);
  }
};

/** Why a start can't set this piece's switch to `enabled`, whichever one of them it names. */
const switchedPieceIssue = (registry: Registry, furniture: string, enabled: boolean): string | undefined => {
  if (!hasSwitch(registry, furniture)) {
    return `"${furniture}" is no powered piece with a switch`;
  }
  const power = registry.furniture.get(furniture)!.power!;
  return enabled && power.fuelLitres === 0 && registry.powerDevices.get(power.device)?.kind === 'generator'
    ? `"${furniture}" is a generator with no fuel, which can't be switched on`
    : undefined;
};

/**
 * Each piece a start switches must have a switch and a name every run resolves: its origin in one of its layout's
 * literal templates, or the one such piece in a compound child of a composed site. An assembly's cells depend on the
 * run's seed, so no cell names a piece there.
 */
const switchesIssues = (registry: Registry, start: StartDef, fail: (path: string, message: string) => void): void => {
  const rows = start.switches ?? [];
  if (rows.length === 0) {
    return;
  }
  const layout = registry.layouts.get(start.site);
  const scenario = registry.scenarios.get(start.site);
  const placed = layout
    ? placedPowerDevices(
        registry,
        layout.buildings
          .filter((building) => buildingSource(registry, building)?.kind === 'template')
          .map((building) => placementOf(registry, building, layout.lootContext)),
      )
    : undefined;
  rows.forEach((row, index) => {
    const path = `.switches[${index}]`;
    const { furniture } = row;
    if ('ask' in row) {
      if (scenario?.kind !== 'composedSite') {
        fail(`${path}.ask`, `site "${start.site}" is not a composed site`);
        return;
      }
      for (const [field, message] of compoundTargetIssues(registry, scenario, row, path)) {
        fail(field, message);
      }
    }
    const refused = switchedPieceIssue(registry, furniture, row.enabled);
    if (refused) {
      fail(`${path}.furniture`, refused);
    } else if (
      'at' in row &&
      !placed?.some(({ type, pos }) => type === furniture && pos.every((value, axis) => value === row.at[axis]))
    ) {
      fail(`${path}.at`, `no "${furniture}" stands placed at ${row.at.join(',')} in a template of "${start.site}"`);
    }
  });
};

/** Reports each skill or attribute a start sets that the content does not define. */
const unknownIds = (
  registry: Registry,
  start: PersonalStartDef,
  section: 'skills' | 'attributes',
  fail: (path: string, message: string) => void,
): void => {
  for (const id of Object.keys(start[section] ?? {})) {
    if (!registry[section].has(id)) {
      fail(`.${section}.${id}`, `no ${section.slice(0, -1)} "${id}"`);
    }
  }
};

/** The starts that share a site with another default start. */
export const rivalDefaultStarts = (registry: Registry): ReadonlySet<string> => {
  const defaults = [...registry.starts.values()].filter((start) => start.defaultForSite);
  return new Set(
    defaults
      .filter((start) => defaults.some((other) => other.id !== start.id && other.site === start.site))
      .map(({ id }) => id),
  );
};

export const startIssues = (registry: Registry): StartIssue[] => {
  const rivals = rivalDefaultStarts(registry);
  return [...registry.starts.values()].flatMap((start) => startRowIssues(registry, start, rivals.has(start.id)));
};

/**
 * One start's issues. Whether another start claims its site's default is passed in, because reading every start to
 * find out would let no start's check be reused where another start was added.
 */
export const startRowIssues = (registry: Registry, start: StartDef, rival: boolean): StartIssue[] => {
  const issues: StartIssue[] = [];
  const fail: Fail = (path, message) => {
    issues.push({ id: start.id, path, message });
  };
  const failExternal: FailExternal = (itemId, message) => {
    issues.push({ section: 'items', id: itemId, path: '.debugStartKit', message });
  };
  const scenario = registry.scenarios.get(start.site);
  if (!(scenario || registry.layouts.has(start.site) || GENERATED_SITES.has(start.site))) {
    fail('.site', `no scenario or layout "${start.site}"`);
  }
  placementIssues(registry, start, scenario, fail);
  switchesIssues(registry, start, fail);
  startSeatIssues(registry, start, fail);
  if (rival) {
    fail('.defaultForSite', `site "${start.site}" has more than one default start`);
  }
  const body = scenario ? registry.body.get(scenario.body) : claimed(registry.body, 'player');
  const reentryFail: Fail = (path, message) => {
    if (typeof path === 'string') {
      fail(`.reentry${path}`, message);
    } else {
      const list = path.list as StartRowList;
      const index = start.reentry[list].findIndex((row) => startRowKey(list, row) === path.element);
      fail(`.reentry.${list}[${index}]${path.path}`, message);
    }
  };
  start.reentry.kit.forEach((entry, index) => {
    if (entry.destination.kind === 'pile') {
      reentryFail(`.kit[${index}].destination`, 'reentry cannot grant world piles');
    }
  });
  for (const [personal, personalFail] of [
    [start, fail],
    [start.reentry, reentryFail],
  ] as const) {
    kitIssues(registry, personal, personalFail, failExternal);
    magicIssues(registry, personal, personalFail);
    unknownIds(registry, personal, 'skills', personalFail);
    unknownIds(registry, personal, 'attributes', personalFail);
    personal.recipes.forEach((id, index) => {
      if (!registry.recipes.has(id)) {
        personalFail(`.recipes[${index}]`, `no recipe "${id}"`);
      }
    });
    if (body && personal.pools.some(({ pool }) => pool === body.resources.exertion)) {
      rowFail(personalFail, 'pools', body.resources.exertion)('.pool', 'body resource is already granted by the body');
    }
    personal.wounds.forEach((wound, index) => {
      if (!body?.bleeding.tiers.some(({ id }) => id === wound.bleeding)) {
        personalFail(`.wounds[${index}].bleeding`, `no bleeding tier "${wound.bleeding}" for this start's body`);
      }
    });
  }
  return issues;
};
