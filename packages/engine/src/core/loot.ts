// Rolling loot tables (`packages/deadvox/DESIGN.md`, "Loot"). A table rolls a number of times; each roll
// picks an entry by weight: an item (with a count and condition range), a nested
// table (rolled in full), or nothing. What comes out is a list of items to make, not
// instances, so worldgen stays free of item uids.

import {
  array,
  boolean,
  check,
  type InferOutput,
  literal,
  maxValue,
  minValue,
  number,
  optional,
  picklist,
  pipe,
  strictObject,
} from 'valibot';
import { claimed } from './capabilities.ts';
import { CONSUMABLE_SLOT } from './consumable.ts';
import type { ItemDef, LootEntry, Registry } from './content.ts';
import { toChunk, type Vec3 } from './coords.ts';
import { spawnHolder } from './holders.ts';
import { magazineSpec } from './magazine.ts';
import { type PaperMapCoverage, paperMapAt } from './paperMap.ts';
import { Rng } from './random.ts';
import { BLOCK_SIZE } from './scale.ts';
import type { LootTableSchema } from './schema/loot.ts';
import { Id } from './schema/primitives.ts';
import type { FixedLootItemDef } from './schema.ts';

type CartridgeOdds = InferOutput<typeof LootTableSchema>['cartridgeOdds'];

const distinct = <T>(values: T[]): boolean => new Set(values).size === values.length;

export const UsageTagSchema = picklist([
  'Residential',
  'Industrial',
  'Medical',
  'Hunting',
  'Police',
  'Military',
  'Infected',
]);
export const UsageSchema = pipe(array(UsageTagSchema), check(distinct, 'usage tags must be unique'));
export const LOOT_TIERS = ['Tier1', 'Tier2', 'Tier3', 'Tier4'] as const;
export const LootTierSchema = picklist(LOOT_TIERS);
export const ItemEconomySchema = strictObject({
  usage: UsageSchema,
  tiers: pipe(array(LootTierSchema), check(distinct, 'tiers must be unique')),
});
export const ItemScarcitySchema = strictObject({
  id: Id,
  ...ItemEconomySchema.entries,
  notLoot: boolean(),
});
/**
 * `lowerTiers` makes the context roll its tier and every tier beneath it, so a deeper area adds a tier and keeps the rest.
 * `abundance` keeps each top-level roll of its points' tables with that chance; fixed items and required points skip it.
 */
export const LootContextSchema = strictObject({
  usage: UsageSchema,
  tier: LootTierSchema,
  lowerTiers: optional(literal(true)),
  abundance: optional(pipe(number(), minValue(0), maxValue(1))),
});

export type ItemEconomy = InferOutput<typeof ItemEconomySchema>;
export type LootContext = InferOutput<typeof LootContextSchema>;
/** The part of a loot context an enclosing assembly hands down to the pieces inside it. */
export type LootDepth = Pick<LootContext, 'tier' | 'lowerTiers'>;
type UsageTag = ItemEconomy['usage'][number];

export const lootDepthOf = ({ tier, lowerTiers }: LootContext): LootDepth => ({
  tier,
  ...(lowerTiers === true ? { lowerTiers } : {}),
});

// An exact point tier must not inherit a building's lower-tier range. Abundance is the place's, so it survives.
export const withLootDepth = (
  context: LootContext,
  depth: LootDepth | undefined,
  tier?: LootContext['tier'],
): LootContext => {
  const resolved = tier === undefined ? depth : { tier };
  if (resolved === undefined) {
    return context;
  }
  return {
    usage: context.usage,
    ...resolved,
    ...(context.abundance === undefined ? {} : { abundance: context.abundance }),
  };
};

const tierReaches = (context: LootContext, tier: (typeof LOOT_TIERS)[number]): boolean =>
  context.lowerTiers === true ? LOOT_TIERS.indexOf(tier) <= LOOT_TIERS.indexOf(context.tier) : tier === context.tier;

export const economyEligible = (economy: ItemEconomy, context: LootContext): boolean =>
  economy.tiers.some((tier) => tierReaches(context, tier)) &&
  economy.usage.some((usage) => context.usage.includes(usage));

export const militaryOnlyEconomy = (economy: ItemEconomy): boolean =>
  economy.usage.length === 1 && economy.usage[0] === 'Military';

export const militaryLootItems = (registry: Registry): ReadonlySet<string> =>
  new Set([...registry.itemEconomy.values()].filter(militaryOnlyEconomy).map((item) => item.id));

type LootSupply =
  | { readonly kind: 'table'; readonly table: string }
  | { readonly kind: 'fixed'; readonly items: readonly FixedLootItemDef[]; readonly table?: string | undefined }
  | { readonly kind: 'empty' };

export interface LootSpawnPoint {
  readonly id: string;
  readonly channel: 'container' | 'surface' | 'corpse' | 'ground';
  readonly position: Vec3;
  readonly destination: Vec3;
  readonly context: LootContext;
  readonly supply: LootSupply;
  readonly required: boolean;
  readonly fixture?: true;
}

export interface LootPointSource {
  readonly site: string;
  readonly building: string;
  /** Include the local vertical coordinate so stress-test storeys cannot alias. */
  readonly anchor: Vec3;
  readonly channel: LootSpawnPoint['channel'];
  readonly position: Vec3;
  readonly destination: Vec3;
  readonly context: LootContext;
  readonly usage?: readonly UsageTag[];
  readonly supply: LootSupply;
  readonly required: boolean;
  readonly fixture?: true;
}

export const lootSpawnPoint = (source: LootPointSource): LootSpawnPoint => ({
  // Tuple encoding prevents separators inside authored IDs from aliasing another source.
  id: JSON.stringify([source.site, source.building, source.anchor, source.channel]),
  channel: source.channel,
  position: [...source.position],
  destination: [...source.destination],
  context: {
    usage: source.usage === undefined ? [...source.context.usage] : [...source.usage],
    tier: source.context.tier,
    ...(source.context.lowerTiers === true ? { lowerTiers: true as const } : {}),
    ...(source.context.abundance === undefined ? {} : { abundance: source.context.abundance }),
  },
  supply: source.supply,
  required: source.required,
  ...(source.fixture === true ? { fixture: true } : {}),
});

export const lootPointStream = (seed: number, point: LootSpawnPoint): Rng => Rng.stream(seed, `loot:${point.id}`);

export const lootPointsByColumn = (
  sources: readonly LootPointSource[],
): ReadonlyMap<string, readonly LootSpawnPoint[]> => {
  const columns = new Map<string, LootSpawnPoint[]>();
  const ids = new Set<string>();
  for (const source of sources) {
    const point = lootSpawnPoint(source);
    if (ids.has(point.id)) {
      throw new Error(`duplicate loot spawn point ${point.id}`);
    }
    ids.add(point.id);
    const key = `${toChunk(point.destination[0])},${toChunk(point.destination[2])}`;
    const points = columns.get(key) ?? [];
    points.push(point);
    columns.set(key, points);
  }
  return columns;
};

const installedLootTypes = (
  registry: Registry,
  item: ItemDef,
  overrides: Readonly<Record<string, string>>,
  attachmentByModelAttachmentId?: ReadonlyMap<string, string>,
): (string | undefined)[] => {
  const attachments = registry.models.get(item.model ?? '')?.gun?.attachments ?? [];
  const children = attachments
    .filter((attachment) => overrides[attachment.mountedAt] === undefined)
    .map((attachment) => {
      if (attachmentByModelAttachmentId) {
        const id = attachmentByModelAttachmentId.get(attachment.id);
        if (id !== undefined) {
          void registry.items.get(id);
        }
        return id;
      }
      return [...registry.items.values()].find(
        (entry) => registry.models.get(entry.model ?? '')?.gun?.attachment?.id === attachment.id,
      )?.id;
    });
  const comesWith = item.consumableSlot?.comesWith;
  if (comesWith !== undefined && overrides[CONSUMABLE_SLOT] === undefined) {
    children.push(comesWith);
  }
  return [...Object.values(overrides), ...children];
};

/** An item no loot context admits: it exists only where content places it by hand. */
const neverSpawns = (economy: ItemEconomy | undefined): boolean =>
  economy === undefined || economy.tiers.length === 0 || economy.usage.length === 0;

/** Why no content may place this item itself: craft escrow is made only by the craft it holds. */
export const escrowIssue = (item: ItemDef): string | undefined =>
  item.workInProgress ? `"${item.id}" is craft escrow, which only a craft creates` : undefined;

/** Why one item is refused; authored placement also admits an item that never spawns, but not craft escrow. */
const admissionIssue = (
  item: ItemDef,
  economy: ItemEconomy | undefined,
  context: LootContext,
  placed: boolean,
): string | undefined => {
  const escrow = placed ? escrowIssue(item) : undefined;
  if (escrow) {
    return escrow;
  }
  return (economy !== undefined && economyEligible(economy, context)) || (placed && neverSpawns(economy))
    ? undefined
    : `"${item.id}" is outside the source loot context`;
};

const typeIssue = (params: {
  readonly registry: Registry;
  readonly root: { readonly type: string; readonly fitted: Readonly<Record<string, string>> };
  readonly context: LootContext;
  readonly placed: boolean;
  readonly attachmentByModelAttachmentId?: ReadonlyMap<string, string> | undefined;
}): string | undefined => {
  const { registry, root, context, placed, attachmentByModelAttachmentId } = params;
  const seen = new Set<string>();
  const pending = [root];
  while (pending.length > 0) {
    const candidate = pending.pop()!;
    if (seen.has(candidate.type)) {
      continue;
    }
    seen.add(candidate.type);
    const item = registry.items.get(candidate.type);
    if (!item) {
      return `no item "${candidate.type}"`;
    }
    const refused = admissionIssue(item, registry.itemEconomy.get(item.id), context, placed);
    if (refused !== undefined) {
      return refused;
    }
    for (const child of installedLootTypes(registry, item, candidate.fitted, attachmentByModelAttachmentId)) {
      if (child === undefined) {
        return 'no item for a default attachment';
      }
      pending.push({ type: child, fitted: {} });
    }
  }
  return undefined;
};

/** Whether random loot may roll the item: its economy must reach the context. */
export const lootTypeIssue = (
  registry: Registry,
  type: string,
  context: LootContext,
  fitted: Readonly<Record<string, string>> = {},
): string | undefined => typeIssue({ registry, root: { type, fitted }, context, placed: false });

/** Indexed variant of `lootTypeIssue` that avoids whole-map `items` scans when a precomputed attachment index exists. */
export const lootTypeIssueWithAttachments = (
  registry: Registry,
  type: string,
  context: LootContext,
  attachmentByModelAttachmentId: ReadonlyMap<string, string>,
): string | undefined =>
  typeIssue({ registry, root: { type, fitted: {} }, context, placed: false, attachmentByModelAttachmentId });

/** Every item a roll of the table can reach, through the nested tables it reaches. */
const reachableItems = (registry: Registry, tableId: string): Set<string> => {
  const seen = new Set([tableId]);
  const pending = [tableId];
  const items = new Set<string>();
  while (pending.length > 0) {
    const table = registry.loot.get(pending.pop()!);
    for (const entry of table?.entries ?? []) {
      if (entry.item !== undefined) {
        items.add(entry.item);
      } else if (entry.table !== undefined && !seen.has(entry.table)) {
        seen.add(entry.table);
        pending.push(entry.table);
      }
    }
  }
  return items;
};

// Validation asks the same table and context of every piece that stocks it, and the walk can reach far.
const refusalVerdicts = new WeakMap<Registry, Map<string, boolean>>();

/**
 * Whether the table names items, through itself or its nested tables, and the context refuses every one, so stock
 * meant to roll never does. A table that names no item, such as one of only nothing rows, is empty by design.
 */
export const refusesEveryItem = (registry: Registry, tableId: string, context: LootContext): boolean => {
  const memo = refusalVerdicts.get(registry) ?? new Map<string, boolean>();
  refusalVerdicts.set(registry, memo);
  const key = JSON.stringify([tableId, context.usage, context.tier, context.lowerTiers === true]);
  const known = memo.get(key);
  if (known !== undefined) {
    return known;
  }
  const items = [...reachableItems(registry, tableId)];
  const refuses = items.length > 0 && items.every((item) => lootTypeIssue(registry, item, context) !== undefined);
  memo.set(key, refuses);
  return refuses;
};

/** Whether authored content may place the item: loot admission, or an item that never spawns. */
export const placedTypeIssue = (
  registry: Registry,
  type: string,
  context: LootContext,
  fitted: Readonly<Record<string, string>> = {},
): string | undefined => typeIssue({ registry, root: { type, fitted }, context, placed: true });

/** Indexed variant of `placedTypeIssue` that avoids whole-map `items` scans when an attachment index exists. */
export const placedTypeIssueWithAttachments = (params: {
  readonly registry: Registry;
  readonly type: string;
  readonly context: LootContext;
  readonly fitted?: Readonly<Record<string, string>> | undefined;
  readonly attachmentByModelAttachmentId: ReadonlyMap<string, string>;
}): string | undefined =>
  typeIssue({
    registry: params.registry,
    root: { type: params.type, fitted: params.fitted ?? {} },
    context: params.context,
    placed: true,
    attachmentByModelAttachmentId: params.attachmentByModelAttachmentId,
  });

export interface Rolled {
  type: string;
  count: number;
  /** Coverage resolved from the immutable loot source, before an item gets a UID. */
  paperMap?: PaperMapCoverage;
  /** 0 to 1, rounded to hundredths so identical rolls stack. */
  condition: number;
  /** Item types fitted to each one, by slot id; only authored fixed loot sets them. */
  fitted?: Readonly<Record<string, string>>;
  /** Consumable charge as a share of full; only authored fixed loot sets it. */
  charge?: number;
  /** A charger's cell that starts charging as its piece is furnished; only authored fixed loot sets it. */
  charging?: true;
  craftedLiquids?: FixedLootItemDef['craftedLiquids'];
  liquidContents?: FixedLootItemDef['liquidContents'];
  /** A magazine's contents in feed order; absent is empty. */
  cartridges?: readonly string[];
  /** The contents of each fitted magazine, by slot id. */
  fittedCartridges?: Readonly<Record<string, readonly string[]>>;
  /** The holder type this comes filled in, `count` being the units inside. */
  holder?: string;
}

/** How an entry packs a packaged item: loose, or how many units of the packaging count each holder gets. */
interface Packing {
  readonly loose?: true | undefined;
  readonly units?: ((count: number) => number) | undefined;
}

const pick = <T extends { weight: number }>(entries: readonly T[], rng: Rng): T => {
  if (entries.length === 1) {
    return entries[0]!;
  }
  const total = entries.reduce((sum, e) => sum + e.weight, 0);
  let r = rng.next() * total;
  for (const entry of entries) {
    r -= entry.weight;
    if (r < 0) {
      return entry;
    }
  }
  return entries.at(-1)!;
};

/**
 * Items for one count of an entry: a packaged item comes as one filled holder per count, a stackable item as stacks
 * of up to its limit, anything else as separate items.
 */
const itemsOf = (
  registry: Registry,
  { type, count, condition, paperMap }: Rolled,
  { loose, units }: Packing = {},
): Rolled[] => {
  const map = paperMap === undefined ? {} : { paperMap };
  const holder = spawnHolder(registry, type, loose);
  if (holder !== undefined) {
    const full = registry.items.get(type)!.packaging!.count;
    return Array.from({ length: count }, () => ({ type, count: units?.(full) ?? full, condition, ...map, holder }));
  }
  const limit = registry.items.get(type)?.stack ?? 1;
  const out: Rolled[] = [];
  for (let left = count; left > 0; left -= limit) {
    out.push({ type, count: Math.min(left, limit), condition, ...map });
  }
  return out;
};

/** A holder never comes empty: a share that rounds to nothing still leaves one unit. */
const unitsAtLeastOne = (units: number): number => Math.max(1, units);

const mapCoverage = (
  item: ItemDef | undefined,
  point: LootSpawnPoint,
  blockSize: number,
): PaperMapCoverage | undefined =>
  item?.paperMap ? paperMapAt(point.position[0] * blockSize, point.position[2] * blockSize) : undefined;

const withMapCoverage = (registry: Registry, point: LootSpawnPoint, blockSize: number, rolled: Rolled): Rolled => {
  const paperMap = mapCoverage(registry.items.get(rolled.type), point, blockSize);
  return { ...rolled, ...(paperMap === undefined ? {} : { paperMap }) };
};

export interface WeightedCandidate {
  readonly type?: string | undefined;
  readonly weight: number;
  readonly fitted?: Readonly<Record<string, string>> | undefined;
  /** Authored by hand rather than rolled from a table, so an item that never spawns is admitted. */
  readonly placed?: true | undefined;
}

export const admittedCandidates = (
  registry: Registry,
  point: LootSpawnPoint,
  candidates: readonly WeightedCandidate[],
) =>
  candidates.filter(
    (candidate) =>
      candidate.type === undefined ||
      (registry.items.has(candidate.type) &&
        ((point.fixture && point.supply.kind === 'fixed') ||
          (candidate.placed === true ? placedTypeIssue : lootTypeIssue)(
            registry,
            candidate.type,
            point.context,
            candidate.fitted,
          ) === undefined)),
  );

/** All item-type choices meet here; explicit fixture stock is not world-economy supply. */
export const selectLootType = (
  registry: Registry,
  point: LootSpawnPoint,
  candidates: readonly WeightedCandidate[],
  rng: Rng,
): string | undefined => {
  const admitted = admittedCandidates(registry, point, candidates);
  return admitted.length === 0 ? undefined : pick(admitted, rng).type;
};

interface RollContext {
  readonly point: LootSpawnPoint;
  readonly rng: Rng;
  readonly blockSize: number;
}

/** An item chosen but not yet loaded; a magazine's load is drawn only after every choice is made. */
interface Selection {
  readonly rolled: Rolled;
  /** The dropping table's cartridge odds, or those of the fixed row. */
  readonly odds: CartridgeOdds;
  /** What an authored fixed row names for its magazine, and so does not draw. */
  readonly authored?: FixedLootItemDef;
}

const fixedItems = (registry: Registry, items: readonly FixedLootItemDef[], context: RollContext): Selection[] =>
  items.flatMap((row) => {
    const {
      item,
      count = 1,
      condition = 1,
      fitted,
      charge,
      charging,
      craftedLiquids,
      liquidContents,
      fill,
      loose,
    } = row;
    const type = selectLootType(
      registry,
      context.point,
      [{ type: item, weight: 1, fitted, placed: true }],
      context.rng,
    );
    if (type === undefined) {
      if (context.point.required) {
        throw new Error(`required loot ${item} is outside source ${context.point.id}`);
      }
      return [];
    }
    return itemsOf(registry, withMapCoverage(registry, context.point, context.blockSize, { type, count, condition }), {
      loose,
      units: fill === undefined ? undefined : (full) => unitsAtLeastOne(Math.round(fill * full)),
    }).map((rolled) => ({
      rolled: {
        ...rolled,
        ...(fitted ? { fitted } : {}),
        ...(charge === undefined ? {} : { charge }),
        ...(charging ? { charging } : {}),
        ...(craftedLiquids === undefined ? {} : { craftedLiquids: craftedLiquids.map((amount) => ({ ...amount })) }),
        ...(liquidContents === undefined ? {} : { liquidContents: { ...liquidContents } }),
      },
      odds: row.cartridgeOdds,
      authored: row,
    }));
  });

const leafCandidates = (entries: readonly LootEntry[]): WeightedCandidate[] =>
  entries.filter((entry) => entry.table === undefined).map((entry) => ({ type: entry.item, weight: entry.weight }));

const tableEntry = (
  registry: Registry,
  point: LootSpawnPoint,
  entries: readonly LootEntry[],
  rng: Rng,
): LootEntry | undefined => {
  const leaves = leafCandidates(entries);
  const branches = entries.filter((entry) => entry.table !== undefined);
  const leafWeight = admittedCandidates(registry, point, leaves).reduce((sum, entry) => sum + entry.weight, 0);
  if (branches.length > 0) {
    // Grouping leaf weights preserves nested-table roll multiplicity without choosing any item outside the selector.
    const branch = pick<LootEntry>(
      [...branches, ...(leafWeight > 0 ? [{ id: 'nothing', weight: leafWeight, nothing: true }] : [])],
      rng,
    );
    if (branch.table !== undefined) {
      return branch;
    }
  }
  const type = selectLootType(registry, point, leaves, rng);
  if (type === undefined) {
    return;
  }
  return pick(
    entries.filter((entry) => entry.item === type),
    rng,
  );
};

/**
 * Whether a top-level roll survives its point's abundance. Only a point below full abundance that is not required draws,
 * so the default leaves the loot stream as it was.
 */
const keepsRoll = (point: LootSpawnPoint, rng: Rng): boolean => {
  const abundance = point.context.abundance ?? 1;
  return point.required || abundance >= 1 || rng.next() < abundance;
};

/** One roll of a table: a nested table rolls in full, an item rolls its count and condition, and nothing rolls nothing. */
const rollOnce = (
  registry: Registry,
  entries: readonly LootEntry[],
  odds: CartridgeOdds,
  context: RollContext,
): Selection[] => {
  const entry = tableEntry(registry, context.point, entries, context.rng);
  if (entry?.table !== undefined) {
    return rollTable(registry, entry.table, context);
  }
  if (entry?.item === undefined) {
    return [];
  }
  const count = entry.count ? context.rng.int(entry.count[0], entry.count[1]) : 1;
  const condition = entry.condition
    ? Math.round(context.rng.range(entry.condition[0], entry.condition[1]) * 100) / 100
    : 1;
  const { fill, loose } = entry;
  return itemsOf(
    registry,
    withMapCoverage(registry, context.point, context.blockSize, { type: entry.item, count, condition }),
    { loose, units: fill && ((full) => unitsAtLeastOne(drawLoad(fill, full, context.rng))) },
  ).map((rolled) => ({ rolled, odds }));
};

/** `topLevel` marks the point's own table, the one place's abundance gates; a nested table rolls in full. */
const rollTable = (registry: Registry, tableId: string, context: RollContext, topLevel = false): Selection[] => {
  const table = registry.loot.get(tableId);
  if (!table) {
    return [];
  }
  const out: Selection[] = [];
  const rolls = context.rng.int(table.rolls[0], table.rolls[1]);
  for (let i = 0; i < rolls; i++) {
    if (!topLevel || keepsRoll(context.point, context.rng)) {
      out.push(...rollOnce(registry, table.entries, table.cartridgeOdds, context));
    }
  }
  return out;
};

/** The cartridge a magazine of this calibre is filled with: one of the odds that fits it, by weight. */
const pickCartridge = (registry: Registry, odds: CartridgeOdds, calibre: string, rng: Rng): string | undefined => {
  const fitting = (odds ?? []).filter(({ item }) => registry.items.get(item)?.ammo?.calibre === calibre);
  return fitting.length === 0 ? undefined : pick(fitting, rng).item;
};

/** A whole count from a share range of capacity, each count equally likely. */
const drawLoad = (spread: readonly [number, number], capacity: number, rng: Rng): number =>
  rng.int(Math.round(spread[0] * capacity), Math.round(spread[1] * capacity));

/**
 * A magazine's contents: an authored type and load stand as given; an unset type comes from the odds, and an unset
 * load from the policy spread. With no type or no load to draw, it stays empty.
 */
const magazineContents = (
  registry: Registry,
  type: string,
  { odds, authored }: Pick<Selection, 'odds' | 'authored'>,
  rng: Rng,
): string[] | undefined => {
  const spec = magazineSpec(registry, type);
  if (spec === undefined) {
    return undefined;
  }
  const cartridge = authored?.cartridge ?? pickCartridge(registry, odds, spec.calibre, rng);
  const spread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  const load = authored?.load ?? (spread === undefined ? 0 : drawLoad(spread, spec.capacity, rng));
  return cartridge === undefined ? undefined : Array.from({ length: load }, () => cartridge);
};

/** Fills a selected magazine, or the magazine fitted in a selected firearm. */
const loaded = (registry: Registry, selection: Selection, rng: Rng): Rolled => {
  const { rolled } = selection;
  const own = magazineContents(registry, rolled.type, selection, rng);
  if (own !== undefined) {
    return { ...rolled, cartridges: own };
  }
  const fittedType = rolled.fitted?.magazine;
  const fitted = fittedType === undefined ? undefined : magazineContents(registry, fittedType, selection, rng);
  return fitted === undefined ? rolled : { ...rolled, fittedCartridges: { magazine: fitted } };
};

const drawnLoads = (registry: Registry, selections: readonly Selection[], rng: Rng): Rolled[] =>
  selections.map((selection) => loaded(registry, selection, rng));

/** A point's loot, split into the fixed items it must deliver and what its table rolled. */
export const rollLootParts = (
  registry: Registry,
  point: LootSpawnPoint,
  rng: Rng,
  blockSize = BLOCK_SIZE,
): { fixed: Rolled[]; rolled: Rolled[] } => {
  const { fixed, rolled } = selectLootParts(registry, point, { point, rng, blockSize });
  // Loads draw last, so a magazine never shifts what a table rolls after it.
  return { fixed: drawnLoads(registry, fixed, rng), rolled: drawnLoads(registry, rolled, rng) };
};

const selectLootParts = (
  registry: Registry,
  point: LootSpawnPoint,
  context: RollContext,
): { fixed: Selection[]; rolled: Selection[] } => {
  switch (point.supply.kind) {
    case 'empty':
      return { fixed: [], rolled: [] };
    case 'table':
      return { fixed: [], rolled: rollTable(registry, point.supply.table, context, true) };
    case 'fixed': {
      const fixed = fixedItems(registry, point.supply.items, context);
      return {
        fixed: point.required ? fixed : [],
        rolled: [
          ...(point.required ? [] : fixed),
          ...(point.supply.table === undefined ? [] : rollTable(registry, point.supply.table, context, true)),
        ],
      };
    }
    default:
      throw new Error('Unknown loot supply');
  }
};

export const rollLoot = (registry: Registry, point: LootSpawnPoint, rng: Rng, blockSize = BLOCK_SIZE): Rolled[] => {
  const { fixed, rolled } = rollLootParts(registry, point, rng, blockSize);
  return [...fixed, ...rolled];
};

export const corpseLootPoint = (table: string, id: number, pos: Vec3): LootSpawnPoint => ({
  id: `corpse:${id}`,
  channel: 'corpse',
  position: [...pos],
  destination: [...pos],
  context: { usage: ['Infected'], tier: 'Tier1' },
  supply: { kind: 'table', table },
  required: false,
});
