import type { Body } from './body.ts';
import { type Character, dominantSide, offSide } from './character.ts';
import type { Vec3 } from './coords.ts';
import { setInitialFill } from './fill.ts';
import type { Inventory, Target } from './inventory.ts';
import { assertItemQuantity, type Item, itemStackLimit, setInitialCylinder, setInitialTube } from './items.ts';
import { toggleLight } from './lights.ts';
import { assertPaperMapItem } from './paperMap.ts';
import type { PersonalStartDef, StartDef, StartKitEntry } from './schema/starts.ts';

export const DEBUG_START_KIT_ID = 'debug_start_kit';

export const startKitOrder = (
  kit: readonly StartKitEntry[],
  fail: (entry: StartKitEntry, suffix: string, message: string) => void,
  externalParents: ReadonlySet<string> = new Set(),
): StartKitEntry[] | undefined => {
  // Kit rows are keyed, so the schema has already refused a repeated id.
  const parents = new Map(kit.map((entry) => [entry.id, entry]));
  let valid = true;
  const ordered: StartKitEntry[] = [];
  const visiting = new Set<StartKitEntry>();
  const visited = new Set<StartKitEntry>();
  const visit = (entry: StartKitEntry): void => {
    if (visited.has(entry)) {
      return;
    }
    if (visiting.has(entry)) {
      fail(entry, '.destination.parent', `cyclic kit ownership at "${entry.id}"`);
      valid = false;
      return;
    }
    visiting.add(entry);
    const { destination } = entry;
    if (destination.kind === 'slot' || destination.kind === 'pocket') {
      const parent = parents.get(destination.parent);
      if (parent) {
        visit(parent);
      } else if (!externalParents.has(destination.parent)) {
        fail(entry, '.destination.parent', `missing parent "${destination.parent}"`);
        valid = false;
      }
    }
    visiting.delete(entry);
    visited.add(entry);
    ordered.push(entry);
  };
  for (const entry of kit) {
    visit(entry);
  }
  return valid ? ordered : undefined;
};

export const assertStartKitQuantity = (
  registry: Inventory['registry'],
  entry: StartKitEntry,
  referencedAsParent: boolean,
  stockpile: boolean,
): void => {
  const count = entry.count ?? 1;
  assertItemQuantity(count);
  const def = registry.items.get(entry.item)!;
  if (count <= itemStackLimit(def, stockpile)) {
    return;
  }
  let reason: string | undefined;
  let advice = 'Use separate kit entries.';
  if (entry.destination.kind === 'hand' || entry.destination.kind === 'worn' || entry.destination.kind === 'slot') {
    reason = `the ${entry.destination.kind} destination takes one instance`;
    advice = 'Lower the count or place extra stock elsewhere.';
  } else if (referencedAsParent) {
    reason = 'another kit entry names this row as its parent';
  } else if (
    [entry.cartridges, entry.tube, entry.cylinder, entry.fill, entry.paperMap, entry.lit].some(
      (state) => state !== undefined,
    )
  ) {
    reason = 'this row carries per-instance state';
  }
  if (reason !== undefined) {
    throw new Error(`Kit quantity ${count} cannot be batched: ${reason}. ${advice}`);
  }
};

const createStartItems = (
  inventory: Inventory,
  entry: StartKitEntry,
  parents: ReadonlyMap<string, Item[]>,
  referencedAsParent: boolean,
): Item[] => {
  const parent = entry.destination.kind === 'pocket' ? parents.get(entry.destination.parent)?.[0] : undefined;
  const stockpile = parent !== undefined && inventory.registry.items.get(parent.type)?.container?.stockpile === true;
  assertPaperMapItem(inventory.registry.items.get(entry.item)!, entry.count ?? 1, entry.paperMap);
  assertStartKitQuantity(inventory.registry, entry, referencedAsParent, stockpile);
  const items = inventory.factory.createMany(inventory.registry, entry.item, entry.count ?? 1, {
    condition: entry.condition ?? 1,
    stockpile,
    ...(entry.paperMap === undefined ? {} : { paperMap: entry.paperMap }),
  });
  for (const item of items) {
    if (entry.cartridges !== undefined) {
      item.cartridges = [...entry.cartridges];
    }
    if (entry.tube !== undefined) {
      setInitialTube(inventory.registry, item, entry.tube);
    }
    if (entry.cylinder !== undefined) {
      setInitialCylinder(inventory.registry, item, entry.cylinder);
    }
    if (entry.fill !== undefined) {
      setInitialFill(inventory.registry, item, entry.fill);
    }
  }
  return items;
};

/** Fittings must exist before a root's persistent worn eligibility can be checked. */
export const assembleStartKit = (
  inventory: Inventory,
  ordered: readonly StartKitEntry[],
  fail: (entry: StartKitEntry, reason: unknown) => void,
  externalParents: ReadonlyMap<string, Item> = new Map(),
): Map<string, Item[]> | undefined => {
  const fittings = ordered.flatMap((entry) =>
    entry.destination.kind === 'slot' ? [{ entry, destination: entry.destination }] : [],
  );
  const assigned = new Map<string, Set<string>>();
  for (const { entry, destination } of fittings) {
    const slots = assigned.get(destination.parent) ?? new Set<string>();
    if (slots.has(destination.slot)) {
      fail(entry, new Error(`slot "${destination.slot}" on "${destination.parent}" is already assigned`));
      return undefined;
    }
    slots.add(destination.slot);
    assigned.set(destination.parent, slots);
  }
  const parentIds = new Set(
    ordered.flatMap(({ destination }) =>
      destination.kind === 'pocket' || destination.kind === 'slot' ? [destination.parent] : [],
    ),
  );
  const items = new Map([...externalParents].map(([id, item]) => [id, [item]]));
  for (const entry of ordered) {
    try {
      items.set(entry.id, createStartItems(inventory, entry, items, parentIds.has(entry.id)));
    } catch (error) {
      fail(entry, error);
      return undefined;
    }
  }
  // Replaced or removed defaults must not veto siblings that are certified together in the completed kit.
  const emptied = [
    ...ordered.flatMap((entry) => (entry.emptySlots ?? []).map((slot) => ({ entry, parent: entry.id, slot }))),
    ...fittings.map(({ entry, destination }) => ({ entry, parent: destination.parent, slot: destination.slot })),
  ];
  for (const { entry, parent, slot } of emptied) {
    try {
      inventory.fitSlot(items.get(parent)![0]!, slot, undefined);
    } catch (error) {
      fail(entry, error);
      return undefined;
    }
  }
  for (const { entry, destination } of fittings) {
    try {
      inventory.fitSlot(items.get(destination.parent)![0]!, destination.slot, items.get(entry.id)![0]!);
    } catch (error) {
      fail(entry, error);
      return undefined;
    }
  }
  return items;
};

export const placeEntry = (
  inventory: Inventory,
  entry: StartKitEntry,
  item: Item,
  parents: ReadonlyMap<string, Item[]>,
): void => {
  const { destination } = entry;
  if (destination.kind === 'slot') {
    return;
  }
  let target: Target;
  if (destination.kind === 'hand') {
    target = {
      kind: 'hand',
      side: destination.role === 'dominant' ? dominantSide(inventory.character) : offSide(inventory.character),
    };
  } else if (destination.kind === 'pile') {
    target = { kind: 'pile', pos: destination.pos };
  } else if (destination.kind === 'pocket') {
    const parent = parents.get(destination.parent)?.[0];
    if (!parent) {
      throw new Error(`missing parent "${destination.parent}"`);
    }
    target = { kind: 'pocket', owner: parent, pocket: destination.pocket };
  } else {
    target = { kind: 'worn' };
  }
  if (!inventory.add(item, target)) {
    throw new Error('ordinary inventory placement refused');
  }
};

const startFailure = (inventory: Inventory, start: PersonalStartDef, path: string, reason: unknown): never => {
  const origin = inventory.registry.contentOrigins.get(`starts:${start.id}`);
  throw new Error(`Start "${start.id}" (${origin?.source ?? 'unattributed start'}) ${path}: ${String(reason)}`);
};

const applyStartFires = (
  inventory: Inventory,
  start: StartDef,
  igniteCell: ((cell: Vec3, strength: number) => boolean) | undefined,
): void => {
  for (const [index, entry] of (start.fires ?? []).entries()) {
    try {
      if (!igniteCell?.(entry.cell, entry.strength)) {
        throw new Error('ignition refused');
      }
    } catch (error) {
      startFailure(inventory, start, `fires[${index}]`, error);
    }
  }
};

export const applyStartKit = (
  inventory: Inventory,
  start: PersonalStartDef,
  calendar = 0,
  externalParents: ReadonlyMap<string, Item> = new Map(),
): void => {
  const fail = (entry: StartKitEntry, reason: unknown): never =>
    startFailure(inventory, start, `kit entry "${entry.id}"`, reason);
  const ordered = startKitOrder(
    start.kit,
    (entry, _suffix, message) => fail(entry, message),
    new Set(externalParents.keys()),
  )!;
  const parents = assembleStartKit(inventory, ordered, fail, externalParents)!;
  for (const entry of ordered) {
    try {
      for (const item of parents.get(entry.id)!) {
        placeEntry(inventory, entry, item, parents);
        if (entry.lit) {
          const refusal = toggleLight(inventory.registry, item, calendar);
          if (refusal !== undefined) {
            throw new Error(refusal);
          }
        }
      }
    } catch (error) {
      fail(entry, error);
    }
  }
};

/** A start's skill levels: `allSkills` for every skill the content defines, then the start's own `skills`. */
export const startSkills = (
  skills: ReadonlyMap<string, unknown>,
  start: Pick<StartDef, 'allSkills' | 'skills'>,
): Record<string, number> => {
  const { allSkills } = start;
  return {
    ...(allSkills === undefined || allSkills === null
      ? {}
      : Object.fromEntries([...skills.keys()].map((id) => [id, allSkills]))),
    ...start.skills,
  };
};

export const debugStartKitFor = (
  registry: Pick<Inventory['registry'], 'items'>,
  start: Pick<PersonalStartDef, 'kit'>,
) => {
  const kit = [...registry.items.values()].find((item) => item.debugStartKit);
  if (!kit?.wearable) {
    return;
  }
  const { slot } = kit.wearable;
  return start.kit.some(
    (entry) => entry.destination.kind === 'worn' && registry.items.get(entry.item)?.wearable?.slot === slot,
  )
    ? undefined
    : kit;
};

const applyDebugStartKit = (
  inventory: Inventory,
  start: PersonalStartDef,
  calendar: number | undefined,
): Item | undefined => {
  const kit = debugStartKitFor(inventory.registry, start);
  if (kit?.wearable && !inventory.worn[kit.wearable.slot]) {
    applyStartKit(
      inventory,
      { ...start, kit: [{ id: DEBUG_START_KIT_ID, item: kit.id, destination: { kind: 'worn' } }] },
      calendar,
    );
    return inventory.worn[kit.wearable.slot];
  }
  return undefined;
};

const debugStartParents = (
  inventory: Inventory,
  start: PersonalStartDef,
  enabled: boolean | undefined,
  calendar: number | undefined,
): ReadonlyMap<string, Item> => {
  const debugKit = enabled ? applyDebugStartKit(inventory, start, calendar) : undefined;
  return debugKit === undefined ? new Map() : new Map([[DEBUG_START_KIT_ID, debugKit]]);
};

export const applyStartState = (
  inventory: Inventory,
  start: StartDef,
  context: {
    fresh: boolean;
    /** Wears the content-selected debug kit before the start kit, when its wear slot is free. */
    debugStartKit?: boolean;
    calendar?: number;
    character: Character;
    body: Body;
    /** Records authored damage on a terrain cell, through the session's own damage owner. */
    damageCell: (cell: Vec3, damage: number) => void;
    /** Ignites an authored cell through the session's fire owner. */
    igniteCell?: (cell: Vec3, strength: number) => boolean;
    loseSupport?: (cell: Vec3) => void;
    /** Sets a placed piece's power switch on or off as the player's would; answers why it can't. */
    setSwitch?: (furniture: string, at: Vec3, enabled: boolean) => string | undefined;
  },
): void => {
  if (!context.fresh) {
    return;
  }
  applyPersonalStartState(inventory, start, context);
  applyStartKit(inventory, { ...start, kit: startKitByOwner(start.kit).world }, context.calendar);
  for (const cell of start.supportLoss ?? []) {
    if (!context.loseSupport) {
      throw new Error('A collapsing start needs a support owner');
    }
    context.loseSupport([...cell]);
  }
  for (const [index, entry] of (start.blockDamage ?? []).entries()) {
    try {
      context.damageCell(entry.cell, entry.damage);
    } catch (error) {
      startFailure(inventory, start, `blockDamage[${index}]`, error);
    }
  }
  applyStartFires(inventory, start, context.igniteCell);
  for (const [index, { furniture, at, enabled }] of (start.switches ?? []).entries()) {
    const refusal = context.setSwitch
      ? context.setSwitch(furniture, [...at], enabled)
      : 'the session has no power owner';
    if (refusal !== undefined) {
      startFailure(inventory, start, `switches[${index}]`, refusal);
    }
  }
};

/** The kit rows that stand in the world, ground piles and what they hold, apart from the character's own. */
export const startKitByOwner = (kit: readonly StartKitEntry[]) => {
  const world = new Set<string>();
  for (const entry of startKitOrder(
    kit,
    (_entry, _suffix, message) => {
      throw new Error(message);
    },
    new Set([DEBUG_START_KIT_ID]),
  )!) {
    const { destination } = entry;
    if (
      destination.kind === 'pile' ||
      ((destination.kind === 'slot' || destination.kind === 'pocket') && world.has(destination.parent))
    ) {
      world.add(entry.id);
    }
  }
  return { world: kit.filter((entry) => world.has(entry.id)), personal: kit.filter((entry) => !world.has(entry.id)) };
};

export const applyPersonalStartState = (
  inventory: Inventory,
  start: PersonalStartDef,
  context: Pick<Parameters<typeof applyStartState>[2], 'calendar' | 'debugStartKit' | 'character' | 'body'>,
): void => {
  applyStartKit(
    inventory,
    { ...start, kit: startKitByOwner(start.kit).personal },
    context.calendar,
    debugStartParents(inventory, start, context.debugStartKit, context.calendar),
  );
  try {
    context.character.initializeAttributes(start.attributes ?? {});
    context.character.initializeProgression(startSkills(inventory.registry.skills, start), start.recipes);
    // After the kit and attributes, so each pool fills to the maximum they resolve.
    context.character.initializeMagic({
      ...start,
      pools: [{ pool: context.body.tuning.resources.exertion }, ...start.pools],
    });
  } catch (error) {
    startFailure(inventory, start, 'progression', error);
  }
  for (const [index, wound] of start.wounds.entries()) {
    const tier = context.body.tuning.bleeding.tiers.findIndex(({ id }) => id === wound.bleeding);
    try {
      context.body.impact(0, wound.region, { bleeding: tier, infectionAtRisk: false });
    } catch (error) {
      startFailure(inventory, start, `wounds[${index}]`, error);
    }
  }
};
