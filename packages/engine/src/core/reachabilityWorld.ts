// Runtime-faithful world-source extraction for static reachability:
// handles authored layouts, composed sites, assembled cities, builtin StressCity / forest,
// loot-context admission, transformed assembly placements, styles, aftermath odds,
// removal/support eligibility, finite bounds, fuel volumes, and Holdout's guaranteed-only floor.

import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from './aftermathOdds.ts';
import { claimed } from './capabilities.ts';
import { benchmarkCityGrid } from './cityPlan.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { CONSUMABLE_SLOT } from './consumable.ts';
import type { FurnitureDef, Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { liftableFurniture } from './furnitureMove.ts';
import { spawnHolder } from './holders.ts';
import type { LiquidAmount } from './liquids.ts';
import {
  corpseLootPoint,
  type LootContext,
  lootDepthOf,
  lootTypeIssue,
  placedTypeIssue,
  withLootDepth,
} from './loot.ts';
import { magazineSpec } from './magazine.ts';
import {
  isEssentialShelterPiece,
  type StaticReachabilityIndex,
  spentCaseId,
  summarizeTemplate,
  summarizeTemplateDirect,
  type TemplateGroundLootSummary,
  type TemplatePieceSummary,
  type TemplateSummary,
  touchStaticIndexSections,
  vehicleFittingPlan,
  withIndexRegistry,
} from './reachabilityIndex.ts';
import type { PowerWorldSummary, StaticPowerNode } from './reachabilityPower.ts';
import type { RegistryReadMemo } from './registryReads.ts';
import { scenarioSources } from './scenarioComposition.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { StartDef } from './schema/starts.ts';
import type { CityScenarioDef, FixedLootItemDef, FixedLootOverrideDef, ScenarioDef, SiteLayoutDef } from './schema.ts';
import { ordinarySpawnWeights } from './settlementSpawns.ts';
import { sitePalette } from './sitePalette.ts';
import {
  type CompiledTemplate,
  compileMapPiece,
  compileTemplate,
  kitSlotChoices,
  type Turn,
  turned,
} from './templates.ts';

const MAX_FINITE_CAP = 1_000_000;
const MAX_LIQUID_MICROLITRES = 1_000_000_000_000;
const CORPSE_CONTEXT = corpseLootPoint('', 0, [0, 0, 0]).context;

export interface ParkedVehicleSource {
  readonly blueprint: string;
  readonly removed?: readonly string[] | undefined;
  readonly liquids?: Readonly<Record<string, LiquidAmount>> | undefined;
  readonly count: number;
}

export interface DamagedItemRecord {
  count: number;
  minCondition: number;
}

export interface EmbeddedCraftedLiquid {
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly burnShare: number;
}

export interface ConditionalFurnitureRemoval {
  readonly furniture: string;
  readonly blockers: readonly string[];
}

export interface WorldSources {
  readonly found: Set<string>;
  readonly placed: Set<string>;
  readonly rolled: Set<string>;
  readonly replenishingItems: Set<string>;
  readonly finiteItemCaps: Map<string, number>;
  readonly damagedItemCaps: Map<string, DamagedItemRecord>;
  readonly damagedFurnitureCounts: Map<string, number>;
  readonly filledLiquids: Set<string>;
  readonly liquidVolumeMicrolitres: Map<string, number>;
  readonly embeddedCraftedLiquids: Map<string, EmbeddedCraftedLiquid[]>;
  readonly maxConsumableFill: Map<string, number>;
  readonly startCaseItems: Set<string>;
  readonly startCartridges: Set<string>;
  readonly placedFurniture: Set<string>;
  readonly placedFurnitureCounts: Map<string, number>;
  readonly removableFurnitureCounts: Map<string, number>;
  readonly conditionallyRemovableFurniture: ConditionalFurnitureRemoval[];
  readonly placedBoardings: Set<string>;
  readonly placedBoardingCounts: Map<string, number>;
  readonly placedDoorLocks: Set<string>;
  readonly placedBlocks: Set<string>;
  readonly powerWorld: PowerWorldSummary;
  readonly vehicles: ParkedVehicleSource[];
  readonly actorTypes: Set<string>;
  readonly hasActors: boolean;
  readonly hasHostileActors: boolean;
  readonly hasSolidWorld: boolean;
  readonly hasFires: boolean;
}

export interface WorldExtractionScope {
  readonly sites?: ReadonlySet<string> | undefined;
  readonly starts?: readonly StartDef[] | undefined;
  readonly items?: ReadonlySet<string> | undefined;
  readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
  readonly reuse?: RegistryReadMemo | undefined;
}

interface LootTableWalkResult {
  readonly items: Map<string, number>;
  readonly damagedItems: Map<string, DamagedItemRecord>;
  readonly holders: Map<string, number>;
  readonly cartridges: Map<string, number>;
}

interface LeafSummaryResolver {
  readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
  readonly reuse?: RegistryReadMemo | undefined;
  readonly localSummaries: Map<string, TemplateSummary | undefined>;
}

interface ExtractionEnv {
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly actorOutfits: Map<string, Set<string>>;
  readonly replenishingActors: Set<string>;
  readonly switchOverrides: ReadonlyMap<string, boolean>;
  readonly placementCounter: { value: number };
  readonly starts?: readonly StartDef[] | undefined;
}

interface TransformFrame {
  readonly size: readonly [number, number, number];
  readonly origin: readonly [number, number, number];
  readonly turn: Turn;
}

const nextCounterValue = (counter: { value: number }): number => {
  const current = counter.value;
  counter.value = current + 1;
  return current;
};

const addFiniteCap = (caps: Map<string, number>, item: string, delta: number): void => {
  if (delta <= 0) {
    return;
  }
  const current = caps.get(item) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return;
  }
  const next =
    delta === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, current + delta);
  caps.set(item, next);
};

const addLiquidVolume = (volumes: Map<string, number>, liquid: string, microlitres: number): void => {
  if (microlitres <= 0) {
    return;
  }
  const current = volumes.get(liquid) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return;
  }
  const next =
    microlitres === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.min(MAX_LIQUID_MICROLITRES, current + microlitres);
  volumes.set(liquid, next);
};

const recordDamagedItem = (
  damaged: Map<string, DamagedItemRecord>,
  item: string,
  count: number,
  condition: number,
): void => {
  if (count <= 0 || condition >= 1) {
    return;
  }
  const existing = damaged.get(item);
  if (!existing) {
    damaged.set(item, {
      count: count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, count),
      minCondition: condition,
    });
    return;
  }
  existing.count =
    existing.count === Number.POSITIVE_INFINITY || count === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.min(MAX_FINITE_CAP, existing.count + count);
  if (condition < existing.minCondition) {
    existing.minCondition = condition;
  }
};

const noteConsumableFill = (registry: Registry, fills: Map<string, number>, itemId: string, share = 1): void => {
  const consumable = registry.items.get(itemId)?.consumable;
  if (!consumable) {
    return;
  }
  const value = Math.max(0, Math.min(1, share)) * consumable.capacity;
  const previous = fills.get(itemId);
  if (previous === undefined || value > previous) {
    fills.set(itemId, value);
  }
};

const aftermathOddsKey = (odds: AftermathOdds | undefined): string => {
  if (!odds) {
    return '';
  }
  return Object.entries(odds)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
};

const transformBox = (
  box: { readonly pos: readonly [number, number, number]; readonly size: readonly [number, number, number] },
  frames: readonly TransformFrame[],
): { readonly pos: Vec3; readonly size: Vec3 } => {
  let pos: Vec3 = [box.pos[0], box.pos[1], box.pos[2]];
  let size: Vec3 = [box.size[0], box.size[1], box.size[2]];
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const frame = frames[i]!;
    const frameSize: Vec3 = [frame.size[0], frame.size[1], frame.size[2]];
    const [ax, az] = turned(frameSize, frame.turn, pos[0], pos[2]);
    const [bx, bz] = turned(frameSize, frame.turn, pos[0] + size[0] - 1, pos[2] + size[2] - 1);
    pos = [frame.origin[0] + Math.min(ax, bx), frame.origin[1] + pos[1], frame.origin[2] + Math.min(az, bz)];
    size = [Math.abs(bx - ax) + 1, size[1], Math.abs(bz - az) + 1];
  }
  return { pos, size };
};

const compileLeafDirect = (registry: Registry, id: string, style?: string): CompiledTemplate | undefined => {
  const template = registry.templates.get(id);
  if (template) {
    return compileTemplate(registry, template);
  }
  const piece = registry.mapPieces.get(id);
  if (!piece) {
    return undefined;
  }
  return compileMapPiece(registry, piece, style === undefined ? undefined : { seed: 0, siteId: '', style });
};

const resolveLeafSummary = (
  index: StaticReachabilityIndex,
  id: string,
  style: string | undefined,
  resolver: LeafSummaryResolver,
): TemplateSummary | undefined => {
  const localKey = `${id}\0${style ?? ''}`;
  if (resolver.localSummaries.has(localKey)) {
    return resolver.localSummaries.get(localKey);
  }
  let summary: TemplateSummary | undefined;
  if (resolver.reuse) {
    summary = resolver.reuse.run(index.registry, `reachability:leafSummary:${id}@${style ?? ''}`, (reading) => {
      const leaf = compileLeafDirect(reading, id, style);
      return leaf ? summarizeTemplateDirect(reading, leaf) : undefined;
    });
  } else {
    let leaf: CompiledTemplate | undefined;
    if (style === undefined && resolver.compiled?.has(id)) {
      leaf = resolver.compiled.get(id);
    } else {
      leaf = compileLeafDirect(index.registry, id, style);
      if (style === undefined) {
        resolver.compiled?.set(id, leaf);
      }
    }
    summary = leaf ? summarizeTemplate(index, leaf) : undefined;
  }
  resolver.localSummaries.set(localKey, summary);
  return summary;
};

interface TransformedPiece {
  readonly summary: TemplatePieceSummary;
  readonly pos: Vec3;
  readonly size: Vec3;
  readonly inheritedDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
}

interface LeafVisitResult {
  readonly pieces: TransformedPiece[];
  readonly groundLoot: {
    readonly point: TemplateGroundLootSummary;
    readonly inheritedDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
  }[];
  readonly spawns: TemplateSummary['spawns'][number][];
  readonly blocks: Set<string>;
  readonly hasSolid: boolean;
  /** Per-furniture multiplicity across distinct slots (max across mutually exclusive slot choices). */
  readonly furnitureSlotMultiplicity: Map<string, number>;
}

const emptyLeafVisit = (): LeafVisitResult => ({
  pieces: [],
  groundLoot: [],
  spawns: [],
  blocks: new Set(),
  hasSolid: false,
  furnitureSlotMultiplicity: new Map(),
});

const mergeDisjointSlot = (target: LeafVisitResult, child: LeafVisitResult): void => {
  target.pieces.push(...child.pieces);
  target.groundLoot.push(...child.groundLoot);
  target.spawns.push(...child.spawns);
  for (const block of child.blocks) {
    target.blocks.add(block);
  }
  if (child.hasSolid) {
    (target as { hasSolid: boolean }).hasSolid = true;
  }
  for (const [furn, count] of child.furnitureSlotMultiplicity) {
    target.furnitureSlotMultiplicity.set(furn, (target.furnitureSlotMultiplicity.get(furn) ?? 0) + count);
  }
};

const mergeExclusiveAlternatives = (alternatives: readonly LeafVisitResult[]): LeafVisitResult => {
  if (alternatives.length === 0) {
    return emptyLeafVisit();
  }
  if (alternatives.length === 1) {
    return alternatives[0]!;
  }
  const out = emptyLeafVisit();
  for (const alt of alternatives) {
    out.pieces.push(...alt.pieces);
    out.groundLoot.push(...alt.groundLoot);
    out.spawns.push(...alt.spawns);
    for (const block of alt.blocks) {
      out.blocks.add(block);
    }
    if (alt.hasSolid) {
      (out as { hasSolid: boolean }).hasSolid = true;
    }
    for (const [furn, count] of alt.furnitureSlotMultiplicity) {
      out.furnitureSlotMultiplicity.set(furn, Math.max(out.furnitureSlotMultiplicity.get(furn) ?? 0, count));
    }
  }
  return out;
};

/**
 * Walks a template, piece, or assembly tree preserving:
 * - transformed root-assembly coordinates `(pos, size)` for every piece (for `fixedLoot` overrides and support checks),
 * - effective `style` and nested `aftermathOdds`,
 * - distinct slot multiplicity (without collapsing repeated leaves), and
 * - `lowerTiers: true` loot depth handed down by enclosing assemblies.
 */
interface WalkTarget {
  readonly id: string;
  readonly style: string | undefined;
  readonly inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'];
  readonly activeOdds: AftermathOdds | undefined;
  readonly frames: readonly TransformFrame[];
}

const buildLeafVisit = (
  summary: TemplateSummary,
  inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
  frames: readonly TransformFrame[],
): LeafVisitResult => {
  const out = emptyLeafVisit();
  if (summary.hasSolid) {
    (out as { hasSolid: boolean }).hasSolid = true;
  }
  for (const block of summary.blocks) {
    out.blocks.add(block);
  }
  for (const piece of summary.pieces) {
    const transformed = transformBox(piece, frames);
    out.pieces.push({ summary: piece, pos: transformed.pos, size: transformed.size, inheritedDepth });
    out.furnitureSlotMultiplicity.set(piece.furniture, (out.furnitureSlotMultiplicity.get(piece.furniture) ?? 0) + 1);
  }
  for (const point of summary.groundLoot) {
    out.groundLoot.push({ point, inheritedDepth });
  }
  out.spawns.push(...summary.spawns);
  return out;
};

const refSizeOf = (registry: Registry, id: string): readonly [number, number, number] | undefined =>
  registry.mapPieces.get(id)?.size ?? registry.mapAssemblies.get(id)?.size ?? registry.templates.get(id)?.size;

const expandPlacementTree = (params: {
  readonly index: StaticReachabilityIndex;
  readonly rootId: string;
  readonly style?: string | undefined;
  readonly resolver: LeafSummaryResolver;
  readonly odds?: AftermathOdds | undefined;
}): LeafVisitResult => {
  const { index, rootId, style: rootStyle, resolver, odds: rootOdds } = params;
  const { registry } = index;
  const activeStack = new Set<string>();

  const expandSlot = (
    slot: NonNullable<ReturnType<Registry['mapAssemblies']['get']>>['slots'][number],
    target: WalkTarget,
    nextDepth: CompiledTemplate['pieces'][number]['lootDepth'],
    nextOdds: AftermathOdds | undefined,
  ): LeafVisitResult => {
    const choiceResults: LeafVisitResult[] = [];
    for (const choice of kitSlotChoices(registry, slot)) {
      if (aftermathWeight(registry, choice, nextOdds) <= 0) {
        continue;
      }
      const childSize = refSizeOf(registry, choice.ref.id);
      if (!childSize) {
        continue;
      }
      choiceResults.push(
        walk({
          id: choice.ref.id,
          style: choice.ref.style ?? target.style,
          inheritedDepth: nextDepth,
          activeOdds: nextOdds,
          frames: [...target.frames, { size: childSize, origin: slot.at, turn: slot.turn }],
        }),
      );
    }
    return mergeExclusiveAlternatives(choiceResults);
  };

  const walk = (target: WalkTarget): LeafVisitResult => {
    if (activeStack.has(target.id)) {
      return emptyLeafVisit();
    }
    const summary = resolveLeafSummary(index, target.id, target.style, resolver);
    if (summary) {
      return buildLeafVisit(summary, target.inheritedDepth, target.frames);
    }
    const assembly = registry.mapAssemblies.get(target.id);
    if (!assembly) {
      return emptyLeafVisit();
    }
    activeStack.add(target.id);
    const nextDepth =
      assembly.lootContext.lowerTiers === true ? lootDepthOf(assembly.lootContext) : target.inheritedDepth;
    const nextOdds = innerAftermathOdds(target.activeOdds, assembly.aftermathOdds);
    const out = emptyLeafVisit();

    for (const slot of assembly.slots) {
      mergeDisjointSlot(out, expandSlot(slot, target, nextDepth, nextOdds));
    }
    for (const join of assembly.joins) {
      const seamPiece = registry.mapPieces.get(join.seam.piece);
      if (!seamPiece) {
        continue;
      }
      mergeDisjointSlot(
        out,
        walk({
          id: join.seam.piece,
          style: target.style,
          inheritedDepth: nextDepth,
          activeOdds: nextOdds,
          frames: [...target.frames, { size: seamPiece.size, origin: join.seam.at, turn: join.seam.turn }],
        }),
      );
    }
    activeStack.delete(target.id);
    return out;
  };

  return walk({ id: rootId, style: rootStyle, inheritedDepth: undefined, activeOdds: rootOdds, frames: [] });
};

const rootLootContextOf = (registry: Registry, id: string): LootContext | undefined =>
  registry.templates.get(id)?.lootContext ??
  registry.mapAssemblies.get(id)?.lootContext ??
  registry.mapPieces.get(id)?.lootContext;

const contextKey = (ctx: LootContext): string =>
  `${ctx.usage.join(',')}|${ctx.tier}|${ctx.lowerTiers === true ? 1 : 0}|${ctx.abundance ?? ''}`;

const isNonBodyDoor = (def: FurnitureDef): boolean => Boolean(def.door && !(def.shape && def.container));

interface PieceRemovalStatus {
  readonly removable: boolean;
  /** Non-empty when removal requires first taking apart fastened piece(s) standing above. */
  readonly takeApartBlockers: readonly string[];
}

const boxesOverlapHorizontally = (
  a: { readonly pos: readonly [number, number, number]; readonly size: readonly [number, number, number] },
  b: { readonly pos: readonly [number, number, number]; readonly size: readonly [number, number, number] },
): boolean =>
  a.pos[0] < b.pos[0] + b.size[0] &&
  b.pos[0] < a.pos[0] + a.size[0] &&
  a.pos[2] < b.pos[2] + b.size[2] &&
  b.pos[2] < a.pos[2] + a.size[2];

interface StandingPieceBox {
  readonly furniture: string;
  readonly pos: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly fixed?: true | undefined;
}

const buildSupportGraph = (pieces: readonly StandingPieceBox[]): number[][] => {
  const n = pieces.length;
  const above: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i += 1) {
    const lower = pieces[i]!;
    const topY = lower.pos[1] + lower.size[1];
    for (let j = 0; j < n; j += 1) {
      if (i === j) {
        continue;
      }
      const upper = pieces[j]!;
      if (upper.pos[1] <= topY && topY < upper.pos[1] + upper.size[1] && boxesOverlapHorizontally(lower, upper)) {
        above[i]!.push(j);
      }
    }
  }
  return above;
};

const classifyPieceClearMode = (registry: Registry, piece: StandingPieceBox): 'free' | 'takeApart' | 'stuck' => {
  const def = registry.furniture.get(piece.furniture);
  if (!def) {
    return 'stuck';
  }
  const liftable = piece.fixed !== true && liftableFurniture(def) && def.massKg !== undefined;
  const ruinable = def.ruin !== undefined && !isNonBodyDoor(def);
  if (liftable || ruinable) {
    return 'free';
  }
  return def.takeApart?.yield === undefined ? 'stuck' : 'takeApart';
};

const collectAboveBlockers = (
  aboveIndices: readonly number[],
  blockersFor: readonly ReadonlySet<string>[],
  ownClearMode: readonly ('free' | 'takeApart' | 'stuck')[],
  pieces: readonly StandingPieceBox[],
): Set<string> => {
  const needed = new Set<string>();
  for (const j of aboveIndices) {
    for (const blocker of blockersFor[j]!) {
      needed.add(blocker);
    }
    if (ownClearMode[j] === 'takeApart') {
      needed.add(pieces[j]!.furniture);
    }
  }
  return needed;
};

/**
 * Evaluates `furnitureMove.ts#removalRefusal` support relationships over a placement's standing pieces:
 * a piece cannot be taken apart while an un-clearable piece stands on its top layer (`pos[1] + size[1]`).
 */
const evaluatePieceRemovability = (registry: Registry, pieces: readonly StandingPieceBox[]): PieceRemovalStatus[] => {
  const n = pieces.length;
  const above = buildSupportGraph(pieces);
  const ownClearMode = pieces.map((piece) => classifyPieceClearMode(registry, piece));

  const clearable = new Array<boolean>(n).fill(false);
  const blockersFor = Array.from({ length: n }, () => new Set<string>());
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (let i = 0; i < n; i += 1) {
      if (clearable[i] || ownClearMode[i] === 'stuck' || !above[i]!.every((j) => clearable[j])) {
        continue;
      }
      clearable[i] = true;
      for (const blocker of collectAboveBlockers(above[i]!, blockersFor, ownClearMode, pieces)) {
        blockersFor[i]!.add(blocker);
      }
      progressed = true;
    }
  }

  return pieces.map((_, i) => {
    if (!above[i]!.every((j) => clearable[j])) {
      return { removable: false, takeApartBlockers: [] };
    }
    return {
      removable: true,
      takeApartBlockers: [...collectAboveBlockers(above[i]!, blockersFor, ownClearMode, pieces)],
    };
  });
};

const createWorldAccumulator = (): WorldSources => ({
  found: new Set(),
  placed: new Set(),
  rolled: new Set(),
  replenishingItems: new Set(),
  finiteItemCaps: new Map(),
  damagedItemCaps: new Map(),
  damagedFurnitureCounts: new Map(),
  filledLiquids: new Set(),
  liquidVolumeMicrolitres: new Map(),
  embeddedCraftedLiquids: new Map(),
  maxConsumableFill: new Map(),
  startCaseItems: new Set(),
  startCartridges: new Set(),
  placedFurniture: new Set(),
  placedFurnitureCounts: new Map(),
  removableFurnitureCounts: new Map(),
  conditionallyRemovableFurniture: [],
  placedBoardings: new Set(),
  placedBoardingCounts: new Map(),
  placedDoorLocks: new Set(),
  placedBlocks: new Set(),
  powerWorld: { nodes: [], wiredGrids: new Set() },
  vehicles: [],
  actorTypes: new Set(),
  hasActors: false,
  hasHostileActors: false,
  hasSolidWorld: false,
  hasFires: false,
});

const recordChannelItem = (
  world: WorldSources,
  itemId: string,
  cap: number,
  options: { readonly channel: 'placed' | 'rolled'; readonly replenishing?: boolean | undefined },
): void => {
  const target = options.channel === 'placed' ? world.placed : world.rolled;
  target.add(itemId);
  addFiniteCap(world.finiteItemCaps, itemId, options.replenishing ? Number.POSITIVE_INFINITY : cap);
  if (options.replenishing) {
    world.replenishingItems.add(itemId);
  }
};

const recordVesselInitialLiquid = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly count: number;
  readonly fillShare?: number | undefined;
  readonly replenishing?: boolean | undefined;
}): void => {
  const { registry, world, itemId, count, fillShare, replenishing } = params;
  const vessel = registry.items.get(itemId)?.vessel;
  if (vessel?.initialContents.kind !== 'filled') {
    return;
  }
  const share = fillShare ?? 1;
  if (share <= 0) {
    return;
  }
  const { liquid, volumeMicrolitres } = vessel.initialContents;
  world.filledLiquids.add(liquid);
  const perVessel = Math.round(volumeMicrolitres * Math.min(1, share));
  if (perVessel > 0) {
    addLiquidVolume(
      world.liquidVolumeMicrolitres,
      liquid,
      replenishing || count === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : perVessel * count,
    );
  }
};

const addDefaultFitted = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly count: number;
  readonly skipSlots?: ReadonlySet<string> | undefined;
  readonly chargeShare?: number | undefined;
  readonly replenishing?: boolean | undefined;
  readonly channel: 'placed' | 'rolled';
}): void => {
  const { index, world, itemId, count, skipSlots, chargeShare, replenishing, channel } = params;
  const { registry } = index;
  const def = registry.items.get(itemId);
  if (!def) {
    return;
  }
  for (const fitted of index.defaultFittedByItem.get(itemId) ?? []) {
    if (skipSlots?.has(fitted.slot)) {
      continue;
    }
    recordChannelItem(world, fitted.item, count, { channel, replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, fitted.item, chargeShare ?? 1);
  }
  const comesWith = def.consumableSlot?.comesWith;
  if (comesWith !== undefined && !skipSlots?.has(CONSUMABLE_SLOT)) {
    recordChannelItem(world, comesWith, count, { channel, replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, comesWith, chargeShare ?? 1);
  }
};

const recordLootMagazineCartridges = (
  registry: Registry,
  itemId: string,
  table: NonNullable<ReturnType<Registry['loot']['get']>>,
  options: {
    readonly rollsMultiplier: number;
    readonly entryCount: number;
    readonly magSpread: readonly [number, number] | undefined;
    readonly cartridges: Map<string, number>;
  },
): void => {
  const spec = magazineSpec(registry, itemId);
  if (!(spec && options.magSpread)) {
    return;
  }
  const maxLoad = Math.round(options.magSpread[1] * spec.capacity);
  if (maxLoad <= 0) {
    return;
  }
  const cap = Math.min(MAX_FINITE_CAP, options.rollsMultiplier * options.entryCount * maxLoad);
  for (const odd of table.cartridgeOdds ?? []) {
    if (odd.weight > 0 && registry.items.get(odd.item)?.ammo?.calibre === spec.calibre) {
      addFiniteCap(options.cartridges, odd.item, cap);
    }
  }
};

const recordLootEntry = (params: {
  readonly registry: Registry;
  readonly entry: NonNullable<ReturnType<Registry['loot']['get']>>['entries'][number];
  readonly table: NonNullable<ReturnType<Registry['loot']['get']>>;
  readonly context: LootContext;
  readonly rollsMultiplier: number;
  readonly magSpread: readonly [number, number] | undefined;
  readonly result: LootTableWalkResult;
}): void => {
  const { registry, entry, table, context, rollsMultiplier, magSpread, result } = params;
  if (entry.item === undefined || (entry.count?.[1] ?? 1) <= 0) {
    return;
  }
  if (lootTypeIssue(registry, entry.item, context) !== undefined) {
    return;
  }
  const holder = spawnHolder(registry, entry.item, entry.loose);
  const itemDef = registry.items.get(entry.item);
  const unitCount = itemDef ? resolveHolderUnitCount(itemDef, holder, entry.fill?.[1]) : 1;
  const rawEntryCount = entry.count?.[1] ?? 1;
  const entryMax = Math.min(MAX_FINITE_CAP, rollsMultiplier * rawEntryCount * unitCount);
  addFiniteCap(result.items, entry.item, entryMax);
  if (entry.condition !== undefined && entry.condition[0] < 1) {
    recordDamagedItem(result.damagedItems, entry.item, entryMax, entry.condition[0]);
  }
  if (holder !== undefined) {
    addFiniteCap(result.holders, holder, Math.min(MAX_FINITE_CAP, rollsMultiplier * rawEntryCount));
  }
  recordLootMagazineCartridges(registry, entry.item, table, {
    rollsMultiplier,
    entryCount: rawEntryCount,
    magSpread,
    cartridges: result.cartridges,
  });
};

const walkLootTable = (params: {
  readonly index: StaticReachabilityIndex;
  readonly tableId: string;
  readonly context: LootContext;
  readonly required: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
}): LootTableWalkResult => {
  const { index, tableId, context, required, memo } = params;
  const key = `${tableId}\0${contextKey(context)}\0${required ? 1 : 0}`;
  const cached = memo.get(key);
  if (cached) {
    return cached;
  }
  const result: LootTableWalkResult = {
    items: new Map(),
    damagedItems: new Map(),
    holders: new Map(),
    cartridges: new Map(),
  };
  const { registry } = index;
  if (!required && context.abundance === 0) {
    memo.set(key, result);
    return result;
  }
  const magSpread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  const visit = (id: string, multiplier: number, stack: Set<string>): void => {
    if (stack.has(id)) {
      return;
    }
    const table = registry.loot.get(id);
    if (!table || table.rolls[1] <= 0) {
      return;
    }
    stack.add(id);
    const rollsMultiplier = Math.min(MAX_FINITE_CAP, multiplier * table.rolls[1]);
    for (const entry of table.entries) {
      if (entry.weight <= 0) {
        continue;
      }
      if (entry.table === undefined) {
        recordLootEntry({ registry, entry, table, context, rollsMultiplier, magSpread, result });
      } else {
        visit(entry.table, rollsMultiplier, stack);
      }
    }
    stack.delete(id);
  };
  visit(tableId, 1, new Set());
  memo.set(key, result);
  return result;
};

const addTableStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly tableId: string;
  readonly context: LootContext;
  readonly required?: boolean | undefined;
  readonly count?: number | undefined;
  readonly replenishing?: boolean | undefined;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, tableId, context, required, count, replenishing, memo } = params;
  const { registry } = index;
  const walked = walkLootTable({ index, tableId, context, required: required === true, memo });
  const multiplier = replenishing ? Number.POSITIVE_INFINITY : (count ?? 1);
  for (const [itemId, perRollMax] of walked.items) {
    const cap =
      multiplier === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, perRollMax * multiplier);
    recordChannelItem(world, itemId, cap, { channel: 'rolled', replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, itemId, 1);
    recordVesselInitialLiquid({ registry, world, itemId, count: cap, replenishing });
    addDefaultFitted({ index, world, itemId, count: cap, channel: 'rolled', replenishing });
  }
  for (const [itemId, damaged] of walked.damagedItems) {
    const cap =
      multiplier === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, damaged.count * multiplier);
    recordDamagedItem(world.damagedItemCaps, itemId, cap, damaged.minCondition);
  }
  for (const [holder, perRollMax] of walked.holders) {
    const cap =
      multiplier === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, perRollMax * multiplier);
    recordChannelItem(world, holder, cap, { channel: 'rolled', replenishing });
  }
  for (const [cartridge, perRollMax] of walked.cartridges) {
    const cap =
      multiplier === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, perRollMax * multiplier);
    world.startCartridges.add(cartridge);
    recordChannelItem(world, cartridge, cap, { channel: 'rolled', replenishing });
  }
};

const resolveHolderUnitCount = (
  def: NonNullable<ReturnType<Registry['items']['get']>>,
  holder: string | undefined,
  fill: number | undefined,
): number => {
  if (holder === undefined || !def.packaging) {
    return 1;
  }
  if (fill === undefined) {
    return def.packaging.count;
  }
  return Math.max(1, Math.round(fill * def.packaging.count));
};

const recordEmbeddedCraftedLiquids = (world: WorldSources, row: FixedLootItemDef): void => {
  if (!row.craftedLiquids || row.craftedLiquids.length === 0) {
    return;
  }
  const list = world.embeddedCraftedLiquids.get(row.item) ?? [];
  const burnShare = row.charge ?? 1;
  for (const crafted of row.craftedLiquids) {
    if (crafted.volumeMicrolitres > 0) {
      list.push({ liquid: crafted.liquid, volumeMicrolitres: crafted.volumeMicrolitres, burnShare });
    }
  }
  if (list.length > 0) {
    world.embeddedCraftedLiquids.set(row.item, list);
  }
};

const addFixedLiquids = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly count: number;
  readonly replenishing?: boolean | undefined;
}): void => {
  const { index, world, row, count, replenishing } = params;
  if (row.liquidContents === undefined) {
    recordVesselInitialLiquid({ registry: index.registry, world, itemId: row.item, count, replenishing });
  } else if (row.liquidContents.kind === 'filled' && row.liquidContents.volumeMicrolitres > 0) {
    world.filledLiquids.add(row.liquidContents.liquid);
    addLiquidVolume(
      world.liquidVolumeMicrolitres,
      row.liquidContents.liquid,
      replenishing || count === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : row.liquidContents.volumeMicrolitres * count,
    );
  }
  recordEmbeddedCraftedLiquids(world, row);
};

const resolveFixedMagazineType = (registry: Registry, row: FixedLootItemDef): string | undefined => {
  if (magazineSpec(registry, row.item) !== undefined) {
    return row.item;
  }
  const fittedMag = row.fitted?.magazine;
  if (fittedMag !== undefined && magazineSpec(registry, fittedMag) !== undefined) {
    return fittedMag;
  }
  return undefined;
};

const addFixedMagazineRounds = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly replenishing?: boolean | undefined;
}): void => {
  const { registry, world, row, replenishing } = params;
  const magType = resolveFixedMagazineType(registry, row);
  if (magType === undefined) {
    return;
  }
  const spec = magazineSpec(registry, magType)!;
  const spread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  const load = row.load ?? (spread === undefined ? 0 : Math.round(spread[1] * spec.capacity));
  if (load <= 0) {
    return;
  }
  const roundCap = replenishing ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, load * (row.count ?? 1));
  const recordRound = (roundId: string) => {
    world.startCartridges.add(roundId);
    recordChannelItem(world, roundId, roundCap, { channel: 'placed', replenishing });
  };
  if (row.cartridge !== undefined) {
    recordRound(row.cartridge);
    return;
  }
  for (const odd of row.cartridgeOdds ?? []) {
    if (odd.weight > 0 && registry.items.get(odd.item)?.ammo?.calibre === spec.calibre) {
      recordRound(odd.item);
    }
  }
};

const addFixedItemStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly context: LootContext;
  readonly fixture?: boolean | undefined;
  readonly replenishing?: boolean | undefined;
  readonly multiplier?: number | undefined;
}): void => {
  const { index, world, row, context, fixture, replenishing, multiplier } = params;
  const { registry } = index;
  const def = registry.items.get(row.item);
  if (!def) {
    return;
  }
  if (!fixture && placedTypeIssue(registry, row.item, context, row.fitted) !== undefined) {
    return;
  }
  const holder = spawnHolder(registry, row.item, row.loose);
  const perHolder = resolveHolderUnitCount(def, holder, row.fill);
  const holderCount = (row.count ?? 1) * (multiplier ?? 1);
  const cap = replenishing ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, holderCount * perHolder);

  recordChannelItem(world, row.item, cap, { channel: 'placed', replenishing });
  if (row.condition !== undefined && row.condition < 1) {
    recordDamagedItem(world.damagedItemCaps, row.item, cap, row.condition);
  }
  noteConsumableFill(registry, world.maxConsumableFill, row.item, row.charge ?? 1);
  if (holder !== undefined) {
    recordChannelItem(world, holder, holderCount, { channel: 'placed', replenishing });
  }
  addFixedLiquids({ index, world, row, count: cap, replenishing });

  const skipSlots = new Set(Object.keys(row.fitted ?? {}));
  for (const childId of Object.values(row.fitted ?? {})) {
    recordChannelItem(world, childId, cap, { channel: 'placed', replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, childId, row.charge ?? 1);
  }
  addDefaultFitted({
    index,
    world,
    itemId: row.item,
    count: cap,
    skipSlots,
    chargeShare: row.charge,
    channel: 'placed',
    replenishing,
  });
  addFixedMagazineRounds({ registry, world, row, replenishing });
};

interface FurniturePresenceOptions {
  readonly grid: string | undefined;
  readonly wired: boolean;
  readonly nodeId: string;
  readonly storedShare?: number | undefined;
  readonly enabledOverride?: boolean | undefined;
  readonly lockId?: string | undefined;
  readonly boardingType?: string | undefined;
  readonly wear?: number | undefined;
  readonly removal?: PieceRemovalStatus | undefined;
  readonly countDelta?: number | undefined;
}

const recordFurnitureRemoval = (
  world: WorldSources,
  furnitureId: string,
  delta: number,
  removal: PieceRemovalStatus,
): void => {
  if (!(removal.removable && delta > 0)) {
    return;
  }
  if (removal.takeApartBlockers.length === 0) {
    world.removableFurnitureCounts.set(furnitureId, (world.removableFurnitureCounts.get(furnitureId) ?? 0) + delta);
  } else {
    world.conditionallyRemovableFurniture.push({ furniture: furnitureId, blockers: removal.takeApartBlockers });
  }
};

const recordFurniturePowerNode = (
  registry: Registry,
  world: WorldSources,
  furnitureId: string,
  options: FurniturePresenceOptions,
): void => {
  const def = registry.furniture.get(furnitureId);
  if (!def?.power) {
    return;
  }
  const device = registry.powerDevices.get(def.power.device);
  const cableOnly = device?.kind === 'switch' && device.cableOnly === true;
  const effectiveGrid = options.wired && !cableOnly ? options.grid : undefined;
  (world.powerWorld.nodes as StaticPowerNode[]).push({
    id: options.nodeId,
    furniture: furnitureId,
    grid: effectiveGrid,
    storedShare: options.storedShare ?? 0,
    ...(options.enabledOverride === undefined ? {} : { enabledOverride: options.enabledOverride }),
  });
};

const addFurniturePresence = (
  registry: Registry,
  world: WorldSources,
  furnitureId: string,
  options: FurniturePresenceOptions,
): void => {
  if (!registry.furniture.has(furnitureId)) {
    return;
  }
  const delta = options.countDelta ?? 1;
  world.placedFurniture.add(furnitureId);
  if (delta > 0) {
    world.placedFurnitureCounts.set(furnitureId, (world.placedFurnitureCounts.get(furnitureId) ?? 0) + delta);
  }
  if (options.wear !== undefined && options.wear > 0) {
    world.damagedFurnitureCounts.set(furnitureId, (world.damagedFurnitureCounts.get(furnitureId) ?? 0) + 1);
  }
  recordFurnitureRemoval(world, furnitureId, delta, options.removal ?? { removable: true, takeApartBlockers: [] });
  if (options.lockId !== undefined) {
    world.placedDoorLocks.add(options.lockId);
  }
  if (options.boardingType !== undefined) {
    world.placedBoardings.add(options.boardingType);
    world.placedBoardingCounts.set(
      options.boardingType,
      (world.placedBoardingCounts.get(options.boardingType) ?? 0) + 1,
    );
  }
  recordFurniturePowerNode(registry, world, furnitureId, options);
};

const addVehiclePresence = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  vehicle: {
    readonly blueprint: string;
    readonly removed?: readonly string[] | undefined;
    readonly liquids?: Readonly<Record<string, LiquidAmount>> | undefined;
  },
  count = 1,
): void => {
  world.vehicles.push({
    blueprint: vehicle.blueprint,
    ...(vehicle.removed ? { removed: vehicle.removed } : {}),
    ...(vehicle.liquids ? { liquids: vehicle.liquids } : {}),
    count,
  });
  const { registry } = index;
  const plan = vehicleFittingPlan(registry, vehicle.blueprint, vehicle.removed);
  for (const fitting of plan) {
    const override = vehicle.liquids?.[fitting.id];
    if (override) {
      if (override.volumeMicrolitres > 0) {
        world.filledLiquids.add(override.liquid);
        addLiquidVolume(world.liquidVolumeMicrolitres, override.liquid, override.volumeMicrolitres * count);
      }
    } else {
      recordVesselInitialLiquid({ registry, world, itemId: fitting.part, count });
    }
    for (const stowed of fitting.stowed) {
      recordChannelItem(world, stowed.item, count, { channel: 'placed' });
      noteConsumableFill(registry, world.maxConsumableFill, stowed.item, 1);
      addDefaultFitted({ index, world, itemId: stowed.item, count, channel: 'placed' });
      if (stowed.fillRange === undefined || stowed.fillRange[1] > 0) {
        recordVesselInitialLiquid({
          registry,
          world,
          itemId: stowed.item,
          count,
          fillShare: stowed.fillRange?.[1] ?? 1,
        });
      }
    }
  }
};

const addSingleOutfitStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actor: NonNullable<ReturnType<Registry['actors']['get']>>;
  readonly outfit: NonNullable<ReturnType<Registry['actorOutfits']['get']>>;
  readonly bagMultiplier: number;
  readonly replenishing: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, actor, outfit, bagMultiplier, replenishing, memo } = params;
  for (const [slot, recipe] of Object.entries(outfit.worn ?? {})) {
    if (actor.outfitBag || actor.wearSlots.includes(slot)) {
      addFixedItemStock({
        index,
        world,
        row: recipe,
        context: CORPSE_CONTEXT,
        replenishing,
        multiplier: bagMultiplier,
      });
    }
  }
  const { carried } = outfit;
  if (carried?.kind === 'table') {
    addTableStock({
      index,
      world,
      tableId: carried.table,
      context: CORPSE_CONTEXT,
      required: true,
      count: bagMultiplier,
      replenishing,
      memo,
    });
  } else if (carried?.kind === 'fixed') {
    for (const row of carried.items) {
      addFixedItemStock({ index, world, row, context: CORPSE_CONTEXT, replenishing, multiplier: bagMultiplier });
    }
    if (carried.table !== undefined) {
      addTableStock({
        index,
        world,
        tableId: carried.table,
        context: CORPSE_CONTEXT,
        required: true,
        count: bagMultiplier,
        replenishing,
        memo,
      });
    }
  }
};

const addActorOutfit = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actorId: string;
  readonly mixId: string;
  readonly replenishing: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, actorId, mixId, replenishing, memo } = params;
  const { registry } = index;
  const actor = registry.actors.get(actorId);
  const mix = registry.outfitMixes.get(mixId);
  if (!(actor && mix)) {
    return;
  }
  const bagMultiplier = actor.outfitBag ? actor.outfitBag.max : 1;
  for (const entry of mix.entries) {
    if (entry.weight <= 0) {
      continue;
    }
    const outfit = registry.actorOutfits.get(entry.outfit);
    if (outfit) {
      addSingleOutfitStock({ index, world, actor, outfit, bagMultiplier, replenishing, memo });
    }
  }
};

interface BuildingVisitContext {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly rootId: string;
  readonly style?: string | undefined;
  readonly buildingLootContext: LootContext;
  readonly fixedLoot?: readonly FixedLootOverrideDef[] | undefined;
  readonly grid: string;
  readonly wired: boolean;
  readonly fixture: boolean;
  readonly includeSpawns: boolean;
  readonly aftermathOdds?: AftermathOdds | undefined;
  readonly buildingOutfitMix?: string | undefined;
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly actorOutfits: Map<string, Set<string>>;
  readonly switchOverrides: ReadonlyMap<string, boolean>;
  readonly placementKey: string;
}

const visitTemplatePiece = (
  ctx: BuildingVisitContext,
  transformed: TransformedPiece,
  options: {
    readonly overridesByPos: ReadonlyMap<string, FixedLootOverrideDef>;
    readonly serial: { value: number };
    readonly removal: PieceRemovalStatus;
    readonly countDelta: number;
  },
): void => {
  const { index, world, buildingLootContext, grid, wired, fixture } = ctx;
  const { registry } = index;
  const piece = transformed.summary;
  const posKey = transformed.pos.join(',');
  const override = options.overridesByPos.get(posKey);
  const baseContext = withLootDepth(
    buildingLootContext,
    piece.lootDepth ?? transformed.inheritedDepth,
    override?.lootTier,
  );
  const usage = override?.lootUsage ?? piece.lootUsage;
  const pointContext: LootContext = usage === undefined ? baseContext : { ...baseContext, usage: [...usage] };
  const switchOverride = ctx.switchOverrides.get(`${piece.furniture}@${posKey}`);

  addFurniturePresence(registry, world, piece.furniture, {
    grid,
    wired,
    nodeId: `${ctx.placementKey}:${piece.furniture}:${nextCounterValue(options.serial)}`,
    storedShare: piece.stored,
    enabledOverride: switchOverride,
    lockId: piece.lockId,
    boardingType: piece.boardingType,
    wear: piece.wear,
    removal: options.removal,
    countDelta: options.countDelta,
  });

  const fixedItems = [...(piece.items ?? []), ...(override?.items ?? [])];
  for (const row of fixedItems) {
    addFixedItemStock({ index, world, row, context: pointContext, fixture });
  }
  const def = registry.furniture.get(piece.furniture);
  if (piece.loot !== undefined && def?.container) {
    addTableStock({
      index,
      world,
      tableId: piece.loot,
      context: pointContext,
      required: fixedItems.some((item) => item.placement !== 'surface'),
      memo: ctx.memo,
    });
  }
};

const visitGroundLootPoint = (
  ctx: BuildingVisitContext,
  point: TemplateGroundLootSummary,
  inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
): void => {
  const { index, world, buildingLootContext, fixture } = ctx;
  const baseContext = withLootDepth(buildingLootContext, point.lootDepth ?? inheritedDepth);
  const pointContext: LootContext =
    point.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...point.lootUsage] };
  if (point.supply.kind === 'table') {
    addTableStock({ index, world, tableId: point.supply.table, context: pointContext, memo: ctx.memo });
  } else if (point.supply.kind === 'fixed') {
    for (const row of point.supply.items) {
      addFixedItemStock({ index, world, row, context: pointContext, fixture });
    }
    if (point.supply.table !== undefined) {
      addTableStock({
        index,
        world,
        tableId: point.supply.table,
        context: pointContext,
        required: true,
        memo: ctx.memo,
      });
    }
  }
};

const recordTemplateSpawns = (ctx: BuildingVisitContext, spawns: TemplateSummary['spawns']): void => {
  if (!ctx.includeSpawns) {
    return;
  }
  for (const spawn of spawns) {
    ctx.world.actorTypes.add(spawn.actor);
    const mix = spawn.outfitMix ?? ctx.buildingOutfitMix;
    if (mix === undefined) {
      continue;
    }
    let mixes = ctx.actorOutfits.get(spawn.actor);
    if (!mixes) {
      mixes = new Set();
      ctx.actorOutfits.set(spawn.actor, mixes);
    }
    mixes.add(mix);
  }
};

const visitBuildingPlacement = (ctx: BuildingVisitContext): void => {
  const { index, world, rootId, style, fixedLoot, grid, wired } = ctx;
  if (wired) {
    (world.powerWorld.wiredGrids as Set<string>).add(grid);
  }
  const overridesByPos = new Map<string, FixedLootOverrideDef>();
  for (const override of fixedLoot ?? []) {
    overridesByPos.set(override.at.join(','), override);
  }
  const expanded = expandPlacementTree({
    index,
    rootId,
    style,
    resolver: ctx.leafResolver,
    odds: ctx.aftermathOdds,
  });
  if (expanded.hasSolid) {
    (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }
  for (const block of expanded.blocks) {
    world.placedBlocks.add(block);
  }
  const removalStatuses = evaluatePieceRemovability(
    index.registry,
    expanded.pieces.map((p) => ({
      furniture: p.summary.furniture,
      pos: p.pos,
      size: p.size,
      ...(p.summary.fixed ? { fixed: true as const } : {}),
    })),
  );
  // Respect per-slot alternative exclusivity when incrementing furniture counts so two choices in one slot
  // do not inflate a single workstation into two copies.
  const remainingQuota = new Map(expanded.furnitureSlotMultiplicity);
  const serial = { value: 0 };
  for (const [pieceIndex, transformed] of expanded.pieces.entries()) {
    const furn = transformed.summary.furniture;
    const quota = remainingQuota.get(furn) ?? 0;
    const countDelta = quota > 0 ? 1 : 0;
    if (quota > 0) {
      remainingQuota.set(furn, quota - 1);
    }
    visitTemplatePiece(ctx, transformed, {
      overridesByPos,
      serial,
      removal: removalStatuses[pieceIndex]!,
      countDelta,
    });
  }
  for (const { point, inheritedDepth } of expanded.groundLoot) {
    visitGroundLootPoint(ctx, point, inheritedDepth);
  }
  recordTemplateSpawns(ctx, expanded.spawns);
};

const addPaletteBlockIds = (registry: Registry, world: WorldSources, ids: readonly number[]): void => {
  for (const id of ids) {
    const def = registry.blocks[id];
    if (!def) {
      continue;
    }
    world.placedBlocks.add(def.id);
    if (def.solid) {
      (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
    }
  }
};

const addCoverProfileBlocks = (
  registry: Registry,
  world: WorldSources,
  treeBlocks: readonly number[],
  profile: NonNullable<
    NonNullable<ReturnType<Registry['siteGeneration']['get']>>['vegetation']
  >['regionProfiles'][string],
): void => {
  if ((profile.density ?? 0) > 0) {
    addPaletteBlockIds(registry, world, treeBlocks);
  }
  if (profile.surface !== undefined) {
    world.placedBlocks.add(profile.surface);
  }
  if (profile.mix) {
    world.placedBlocks.add(profile.mix.fallback);
    for (const layer of profile.mix.layers) {
      world.placedBlocks.add(layer.surface);
    }
  }
};

const addNaturalPaletteBlocks = (
  registry: Registry,
  world: WorldSources,
  options: { readonly includeTrees: boolean; readonly coverClasses?: readonly string[] },
): void => {
  const siteGen = claimed(registry.siteGeneration, 'authoredSite');
  if (!siteGen) {
    return;
  }
  const palette = sitePalette(registry);
  const treeBlocks = [palette.trees.trunk, palette.trees.branch, palette.trees.leaves, palette.leafLitter];
  addPaletteBlockIds(registry, world, [
    palette.terrain.grass,
    palette.terrain.dirt,
    palette.terrain.rock,
    palette.terrain.sand,
    palette.terrain.water,
    ...(options.includeTrees ? treeBlocks : []),
  ]);
  const regionProfiles = siteGen.vegetation?.regionProfiles ?? {};
  for (const classId of options.coverClasses ?? []) {
    const profile = regionProfiles[classId];
    if (profile) {
      addCoverProfileBlocks(registry, world, treeBlocks, profile);
    }
  }
};

const buildSwitchOverrideMap = (starts: readonly StartDef[] | undefined): Map<string, boolean> => {
  const overrides = new Map<string, boolean>();
  for (const start of starts ?? []) {
    for (const entry of start.switches ?? []) {
      if ('at' in entry) {
        overrides.set(`${entry.furniture}@${entry.at.join(',')}`, entry.enabled);
      }
    }
  }
  return overrides;
};

const addPoolBuildingSources = (
  registry: Registry,
  poolId: string,
): readonly { readonly id: string; readonly style?: string | undefined }[] =>
  (registry.mapPools.get(poolId)?.choices ?? [])
    .filter(({ weight, atLeast }) => weight > 0 || atLeast !== undefined)
    .map(({ ref }) => ({ id: ref.id, ...(ref.style ? { style: ref.style } : {}) }));

const extractLayoutShowroom = (index: StaticReachabilityIndex, world: WorldSources, layout: SiteLayoutDef): void => {
  const { showroom } = layout;
  if (!showroom) {
    return;
  }
  const showroomGrid = showroom.grid ?? `showroom:${layout.id}`;
  (world.powerWorld.wiredGrids as Set<string>).add(showroomGrid);
  for (const [sIdx, slot] of showroom.slots.entries()) {
    addFurniturePresence(index.registry, world, slot.furniture, {
      grid: showroomGrid,
      wired: true,
      nodeId: `showroom:${layout.id}:${slot.furniture}:${sIdx}`,
    });
    for (const item of slot.items ?? []) {
      addFixedItemStock({ index, world, row: item, context: layout.lootContext, fixture: true });
    }
  }
};

const extractLayoutActors = (
  registry: Registry,
  world: WorldSources,
  layout: SiteLayoutDef,
  actorOutfits: Map<string, Set<string>>,
): void => {
  const popMixes = new Set<string>();
  if (layout.population?.defaultOutfitMix) {
    popMixes.add(layout.population.defaultOutfitMix);
  }
  for (const area of layout.population?.areas ?? []) {
    popMixes.add(area.outfitMix);
  }
  const addActor = (actorId: string, mix?: string) => {
    world.actorTypes.add(actorId);
    const mixes = actorOutfits.get(actorId) ?? new Set<string>();
    if (mix !== undefined) {
      mixes.add(mix);
    }
    for (const popMix of popMixes) {
      mixes.add(popMix);
    }
    if (mixes.size > 0) {
      actorOutfits.set(actorId, mixes);
    }
  };
  for (const spawn of layout.actors) {
    if ((spawn.chance ?? 1) > 0) {
      addActor(spawn.type, spawn.outfitMix);
    }
  }
  for (const horde of layout.hordes ?? []) {
    const type = horde.type ?? claimed(registry.actors, 'settlementHorde')?.id;
    if (type !== undefined) {
      addActor(type);
    }
  }
};

const extractLayoutSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  layout: SiteLayoutDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  for (const [bIdx, building] of layout.buildings.entries()) {
    const rootCtx = rootLootContextOf(registry, building.template) ?? layout.lootContext;
    const buildingLootContext: LootContext = building.lootContext ?? {
      usage: rootCtx.usage,
      tier: layout.lootContext.tier,
    };
    visitBuildingPlacement({
      index,
      world,
      rootId: building.template,
      buildingLootContext,
      fixedLoot: building.fixedLoot,
      grid: building.grid ?? `layout:${layout.id}#${bIdx}`,
      wired: building.wired !== false,
      fixture: layout.demo === true,
      includeSpawns: layout.authoredMarkers !== false,
      aftermathOdds: innerAftermathOdds(layout.aftermathOdds, building.aftermathOdds),
      buildingOutfitMix: building.outfitMix ?? layout.population?.defaultOutfitMix,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `layout:${layout.id}:${nextCounterValue(env.placementCounter)}`,
    });
  }
  for (const vehicle of layout.vehicles ?? []) {
    addVehiclePresence(index, world, vehicle);
  }
  extractLayoutShowroom(index, world, layout);
  extractLayoutActors(registry, world, layout, env.actorOutfits);
  const coverClasses = layout.cover?.rules.flatMap((rule) => rule.classes) ?? [];
  addNaturalPaletteBlocks(registry, world, {
    includeTrees: layout.woodlands.length > 0,
    coverClasses,
  });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const addOccupantActors = (
  world: WorldSources,
  occupants:
    | {
        readonly count: readonly [number, number];
        readonly actors: readonly { readonly actor: string; readonly weight: number }[];
      }
    | undefined,
): void => {
  if (!occupants || occupants.count[1] <= 0) {
    return;
  }
  for (const row of occupants.actors) {
    if (row.weight > 0) {
      world.actorTypes.add(row.actor);
    }
  }
};

const extractComposedCompoundAsk = (
  registry: Registry,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'compound' }>;
    readonly visitSourceId: (rootId: string, gridKey: string, style?: string) => void;
  },
): void => {
  const { ask, visitSourceId } = options;
  for (const child of ask.children) {
    const sources =
      child.template === undefined ? addPoolBuildingSources(registry, child.pool!) : [{ id: child.template }];
    for (const source of sources) {
      visitSourceId(source.id, `composed:${scenarioId}:${ask.id}:${child.id}:${source.id}`, source.style);
    }
  }
  if (ask.paving?.surface) {
    world.placedBlocks.add(ask.paving.surface);
  }
  addOccupantActors(world, ask.occupants);
};

const extractComposedFillAsk = (
  registry: Registry,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'fill' }>;
    readonly visitSourceId: (rootId: string, gridKey: string, style?: string) => void;
  },
): void => {
  const { ask, visitSourceId } = options;
  for (const row of ask.mix) {
    if (row.count <= 0) {
      continue;
    }
    for (const source of addPoolBuildingSources(registry, row.pool)) {
      visitSourceId(source.id, `composed:${scenarioId}:${ask.id}:${source.id}`, source.style);
    }
    addOccupantActors(world, row.occupants);
  }
  // A fill `rest` row with `emptyShare >= 1` leaves 100% of remaining cells empty and places nothing.
  if ((ask.rest.emptyShare ?? 0) < 1) {
    for (const source of addPoolBuildingSources(registry, ask.rest.pool)) {
      visitSourceId(source.id, `composed:${scenarioId}:${ask.id}:rest:${source.id}`, source.style);
    }
    addOccupantActors(world, ask.rest.occupants);
  }
};

const extractComposedPlaceAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'place' }>;
    readonly visitSourceId: (rootId: string, gridKey: string, style?: string) => void;
  },
): void => {
  const { ask, visitSourceId } = options;
  const sources =
    ask.template === undefined ? addPoolBuildingSources(index.registry, ask.pool!) : [{ id: ask.template }];
  for (const source of sources) {
    visitSourceId(source.id, `composed:${scenarioId}:${ask.id}:${source.id}`, source.style);
  }
  for (const vehicle of ask.vehicles ?? []) {
    addVehiclePresence(index, world, vehicle);
  }
};

const extractComposedAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  options: {
    readonly ask: ComposedSiteDef['asks'][number];
    readonly visitSourceId: (rootId: string, gridKey: string, style?: string) => void;
  },
): void => {
  const { registry } = index;
  const { ask, visitSourceId } = options;
  if (ask.kind === 'place') {
    extractComposedPlaceAsk(index, world, scenario.id, { ask, visitSourceId });
  } else if (ask.kind === 'compound') {
    extractComposedCompoundAsk(registry, world, scenario.id, { ask, visitSourceId });
  } else if (ask.kind === 'fill') {
    extractComposedFillAsk(registry, world, scenario.id, { ask, visitSourceId });
  } else if (ask.kind === 'roads') {
    for (const road of ask.roads) {
      const surface = registry.roadProfiles.get(road.profile)?.surface;
      if (surface !== undefined) {
        world.placedBlocks.add(surface);
      }
    }
  }
};

const extractComposedSiteActors = (
  registry: Registry,
  world: WorldSources,
  scenario: ComposedSiteDef,
  replenishingActors: Set<string>,
): void => {
  if (scenario.population.roaming.length > 0) {
    for (const [type, weight] of ordinarySpawnWeights(registry)) {
      if (weight > 0) {
        world.actorTypes.add(type);
      }
    }
  }
  for (const rule of scenario.eventRules) {
    for (const effect of rule.effects) {
      for (const member of effect.members) {
        world.actorTypes.add(member.actor);
      }
    }
  }
  for (const row of scenario.waves?.roster ?? []) {
    world.actorTypes.add(row.actor);
    replenishingActors.add(row.actor);
  }
};

const extractComposedSiteSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  const visitSourceId = (rootId: string, gridKey: string, style?: string) => {
    const rootCtx = rootLootContextOf(registry, rootId) ?? scenario.lootContext;
    visitBuildingPlacement({
      index,
      world,
      rootId,
      style,
      buildingLootContext: { usage: rootCtx.usage, tier: scenario.lootContext.tier },
      grid: gridKey,
      wired: true,
      fixture: false,
      includeSpawns: scenario.population.authoredMarkers,
      aftermathOdds: scenario.aftermathOdds,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `composed:${scenario.id}:${nextCounterValue(env.placementCounter)}`,
    });
  };
  for (const ask of scenario.asks) {
    extractComposedAsk(index, world, scenario, { ask, visitSourceId });
  }
  extractComposedSiteActors(registry, world, scenario, env.replenishingActors);
  const coverClasses = scenario.cover?.rules.flatMap((rule) => rule.classes) ?? [];
  addNaturalPaletteBlocks(registry, world, {
    includeTrees: scenario.woodlands.length > 0,
    coverClasses,
  });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const collectCityPopulationMixes = (scenario: CityScenarioDef): Set<string> => {
  const popMixes = new Set<string>();
  if (scenario.population.outfit?.defaultOutfitMix) {
    popMixes.add(scenario.population.outfit.defaultOutfitMix);
  }
  for (const area of scenario.population.outfit?.areas ?? []) {
    popMixes.add(area.outfitMix);
  }
  for (const lot of scenario.city.lots ?? []) {
    if (lot.outfitMix) {
      popMixes.add(lot.outfitMix);
    }
  }
  return popMixes;
};

const addCompositionFixedLoot = (
  scenario: CityScenarioDef,
  addFixedFor: (templateId: string, overrides: readonly FixedLootOverrideDef[] | undefined) => void,
): void => {
  const { composition } = scenario;
  if (!composition) {
    return;
  }
  addFixedFor(scenario.serviceTemplate, composition.fixedLoot);
  for (const lead of composition.leads) {
    addFixedFor(lead.template, lead.fixedLoot);
  }
  for (const event of composition.events ?? []) {
    addFixedFor(event.template, event.fixedLoot);
  }
  for (const stop of composition.stops ?? []) {
    const lot = scenario.city.lots?.find(({ id }) => id === stop.lot);
    if (lot?.source && lot.source.kind !== 'pool') {
      addFixedFor(lot.source.id, stop.fixedLoot);
    }
  }
};

const collectCityFixedLoot = (
  scenario: CityScenarioDef,
  starts: readonly StartDef[] | undefined,
): Map<string, FixedLootOverrideDef[]> => {
  const fixedLootByTemplate = new Map<string, FixedLootOverrideDef[]>();
  const addFixedFor = (templateId: string, overrides: readonly FixedLootOverrideDef[] | undefined) => {
    if (!overrides || overrides.length === 0) {
      return;
    }
    const list = fixedLootByTemplate.get(templateId) ?? [];
    list.push(...overrides);
    fixedLootByTemplate.set(templateId, list);
  };
  addCompositionFixedLoot(scenario, addFixedFor);
  for (const start of starts ?? []) {
    if (start.site === scenario.id && start.placement) {
      addFixedFor(start.placement.template, start.placement.fixedLoot);
    }
  }
  return fixedLootByTemplate;
};

const extractCityActors = (
  registry: Registry,
  world: WorldSources,
  scenario: CityScenarioDef,
  env: ExtractionEnv,
): void => {
  const popMixes = collectCityPopulationMixes(scenario);
  const addActorWithPop = (actorId: string, replenishing: boolean) => {
    world.actorTypes.add(actorId);
    if (replenishing) {
      env.replenishingActors.add(actorId);
    }
    if (popMixes.size === 0) {
      return;
    }
    const mixes = env.actorOutfits.get(actorId) ?? new Set<string>();
    for (const mix of popMixes) {
      mixes.add(mix);
    }
    env.actorOutfits.set(actorId, mixes);
  };
  if (scenario.population.hordes > 0) {
    const provider = claimed(registry.actors, 'settlementHorde');
    if (provider) {
      addActorWithPop(provider.id, false);
    }
  }
  if (scenario.population.settlementPressure) {
    for (const [type, weight] of ordinarySpawnWeights(registry)) {
      if (weight > 0) {
        addActorWithPop(type, true);
      }
    }
  }
  for (const rule of scenario.eventRules) {
    for (const effect of rule.effects) {
      for (const member of effect.members) {
        addActorWithPop(member.actor, false);
      }
    }
  }
};

const extractCityScenarioSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: CityScenarioDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  const content = scenarioSources(registry, [scenario], env.starts);
  const fixedLootByTemplate = collectCityFixedLoot(scenario, env.starts);
  const allTemplates = new Set<string>([
    ...content.templates,
    ...(scenario.city.streetProps ?? []),
    ...(scenario.city.perimeter?.lining ? [scenario.city.perimeter.lining.assembly] : []),
    ...(scenario.city.perimeter?.gate ? [scenario.city.perimeter.gate.assembly] : []),
  ]);
  for (const templateId of allTemplates) {
    const rootCtx = rootLootContextOf(registry, templateId);
    if (!rootCtx) {
      continue;
    }
    visitBuildingPlacement({
      index,
      world,
      rootId: templateId,
      buildingLootContext: rootCtx,
      fixedLoot: fixedLootByTemplate.get(templateId),
      grid: `city:${scenario.id}:${templateId}`,
      wired: true,
      fixture: false,
      includeSpawns: scenario.population.authoredMarkers,
      aftermathOdds: scenario.aftermathOdds,
      buildingOutfitMix: scenario.population.outfit?.defaultOutfitMix,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `city:${scenario.id}:${nextCounterValue(env.placementCounter)}`,
    });
  }
  if (scenario.city.perimeter) {
    world.placedBlocks.add(scenario.city.perimeter.block);
    if (scenario.city.perimeter.wire) {
      world.placedBlocks.add(scenario.city.perimeter.wire.block);
    }
  }
  extractCityActors(registry, world, scenario, env);
  addNaturalPaletteBlocks(registry, world, { includeTrees: false });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const extractStressCitySources = (index: StaticReachabilityIndex, world: WorldSources, env: ExtractionEnv): void => {
  const { registry } = index;
  if (registry.cityBenchmarks.size !== 1) {
    return;
  }
  const grid = benchmarkCityGrid(registry);
  const templateIds = new Set<string>();
  for (const choice of [...grid.templates, ...(grid.ring?.templates ?? [])]) {
    if (choice.weight > 0 && choice.atMost !== 0) {
      templateIds.add(choice.id);
    }
  }
  for (const prop of grid.streetProps ?? []) {
    templateIds.add(prop);
  }
  for (const templateId of templateIds) {
    const rootCtx = rootLootContextOf(registry, templateId);
    if (!rootCtx) {
      continue;
    }
    visitBuildingPlacement({
      index,
      world,
      rootId: templateId,
      buildingLootContext: rootCtx,
      grid: `stress-city:${templateId}`,
      wired: true,
      fixture: false,
      // `StressCity` (`CitySite`) spawns no actors.
      includeSpawns: false,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `stress-city:${nextCounterValue(env.placementCounter)}`,
    });
  }
  addNaturalPaletteBlocks(registry, world, { includeTrees: false });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const collectOccupiedKitSlots = (kit: StartDef['kit']): Map<string, Set<string>> => {
  const occupied = new Map<string, Set<string>>();
  for (const entry of kit) {
    if (entry.destination.kind !== 'slot') {
      continue;
    }
    let slots = occupied.get(entry.destination.parent);
    if (!slots) {
      slots = new Set();
      occupied.set(entry.destination.parent, slots);
    }
    slots.add(entry.destination.slot);
  }
  return occupied;
};

const addStartCylinderChambers = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  entry: StartDef['kit'][number],
  count: number,
): void => {
  if (!entry.cylinder) {
    return;
  }
  const calibre = index.firearmCalibre.get(entry.item);
  for (const chamber of entry.cylinder.chambers) {
    if (chamber.state === 'round') {
      world.startCartridges.add(chamber.roundType);
      recordChannelItem(world, chamber.roundType, count, { channel: 'placed' });
    } else if (chamber.state === 'case' && calibre !== undefined) {
      const caseId = spentCaseId(calibre);
      world.startCaseItems.add(caseId);
      recordChannelItem(world, caseId, count, { channel: 'placed' });
    }
  }
};

const addStartKitEntry = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  entry: StartDef['kit'][number],
  occupiedSlotsByParent: ReadonlyMap<string, ReadonlySet<string>>,
): void => {
  const { registry } = index;
  if (!registry.items.has(entry.item)) {
    return;
  }
  const count = entry.count ?? 1;
  recordChannelItem(world, entry.item, count, { channel: 'placed' });
  if (entry.condition !== undefined && entry.condition < 1) {
    recordDamagedItem(world.damagedItemCaps, entry.item, count, entry.condition);
  }
  noteConsumableFill(registry, world.maxConsumableFill, entry.item, entry.fill ?? 1);
  recordVesselInitialLiquid({ registry, world, itemId: entry.item, count, fillShare: entry.fill ?? 1 });
  const skipSlots = new Set<string>([...(entry.emptySlots ?? []), ...(occupiedSlotsByParent.get(entry.id) ?? [])]);
  addDefaultFitted({
    index,
    world,
    itemId: entry.item,
    count,
    skipSlots,
    chargeShare: entry.fill,
    channel: 'placed',
  });
  for (const round of [...(entry.cartridges ?? []), ...(entry.tube ?? [])]) {
    world.startCartridges.add(round);
    recordChannelItem(world, round, count, { channel: 'placed' });
  }
  addStartCylinderChambers(index, world, entry, count);
};

const addStartKitSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  starts: readonly StartDef[] | undefined,
  extraItems: ReadonlySet<string> | undefined,
): void => {
  const { registry } = index;
  for (const start of starts ?? []) {
    if ((start.fires?.length ?? 0) > 0) {
      (world as { hasFires: boolean }).hasFires = true;
    }
    const occupied = collectOccupiedKitSlots(start.kit);
    for (const entry of start.kit) {
      addStartKitEntry(index, world, entry, occupied);
    }
  }
  for (const itemId of extraItems ?? []) {
    if (!registry.items.has(itemId)) {
      continue;
    }
    recordChannelItem(world, itemId, 1, { channel: 'placed' });
    noteConsumableFill(registry, world.maxConsumableFill, itemId, 1);
    recordVesselInitialLiquid({ registry, world, itemId, count: 1 });
    addDefaultFitted({ index, world, itemId, count: 1, channel: 'placed' });
  }
};

const isActorHostile = (registry: Registry, actorId: string): boolean => {
  const actor = registry.actors.get(actorId);
  if (!actor) {
    return false;
  }
  return Boolean(
    actor.attack !== undefined ||
      actor.abilities.includes('acidSpit') ||
      actor.abilities.includes('pounce') ||
      actor.agent !== undefined,
  );
};

const collectExplicitSiteSelections = (
  registry: Registry,
  siteIds: ReadonlySet<string>,
  pushLayout: (layout: SiteLayoutDef | undefined) => void,
  scenarios: ScenarioDef[],
): void => {
  for (const siteId of siteIds) {
    const layout = registry.layouts.get(siteId);
    if (layout && !layout.demo) {
      pushLayout(layout);
    }
    const scenario = registry.scenarios.get(siteId);
    if (scenario) {
      scenarios.push(scenario);
    }
  }
};

const collectSelectedSites = (
  registry: Registry,
  scope: WorldExtractionScope,
): { readonly layouts: SiteLayoutDef[]; readonly scenarios: ScenarioDef[] } => {
  const layouts: SiteLayoutDef[] = [];
  const scenarios: ScenarioDef[] = [];
  const seenLayoutIds = new Set<string>();
  const pushLayout = (layout: SiteLayoutDef | undefined) => {
    if (layout && !seenLayoutIds.has(layout.id)) {
      seenLayoutIds.add(layout.id);
      layouts.push(layout);
    }
  };

  if (scope.sites === undefined) {
    for (const layout of registry.layouts.values()) {
      if (!layout.demo) {
        pushLayout(layout);
      }
    }
    scenarios.push(...registry.scenarios.values());
  } else {
    collectExplicitSiteSelections(registry, scope.sites, pushLayout, scenarios);
  }
  for (const { site } of scope.starts ?? []) {
    if (scope.sites === undefined || scope.sites.has(site)) {
      const layout = registry.layouts.get(site);
      if (layout?.demo) {
        pushLayout(layout);
      }
    }
  }
  return { layouts, scenarios };
};

const wantsBuiltinSite = (registry: Registry, scope: WorldExtractionScope, siteId: string): boolean => {
  if (registry.layouts.has(siteId) || registry.scenarios.has(siteId)) {
    return false;
  }
  if (scope.sites?.has(siteId)) {
    return true;
  }
  const selected = scope.sites === undefined || scope.sites.has(siteId);
  return selected && (scope.starts ?? []).some((start) => start.site === siteId);
};

const finalizeWorldSources = (index: StaticReachabilityIndex, world: WorldSources, env: ExtractionEnv): void => {
  const { registry } = index;
  for (const actorId of world.actorTypes) {
    const replenishing = env.replenishingActors.has(actorId);
    const lootTable = registry.actors.get(actorId)?.loot;
    if (lootTable !== undefined) {
      addTableStock({ index, world, tableId: lootTable, context: CORPSE_CONTEXT, replenishing, memo: env.memo });
    }
    for (const mixId of env.actorOutfits.get(actorId) ?? []) {
      addActorOutfit({ index, world, actorId, mixId, replenishing, memo: env.memo });
    }
  }
  for (const item of world.placed) {
    world.found.add(item);
  }
  for (const item of world.rolled) {
    world.found.add(item);
  }
  for (const item of world.found) {
    if (registry.items.get(item)?.ammo) {
      world.startCartridges.add(item);
    }
  }
  (world as { hasActors: boolean }).hasActors = world.actorTypes.size > 0;
  (world as { hasHostileActors: boolean }).hasHostileActors = [...world.actorTypes].some((id) =>
    isActorHostile(registry, id),
  );
};

interface SiteWorldFragment {
  readonly world: WorldSources;
  readonly actorOutfits: ReadonlyMap<string, ReadonlySet<string>>;
  readonly replenishingActors: ReadonlySet<string>;
}

const mergeSet = <T>(target: Set<T>, source: ReadonlySet<T>): void => {
  for (const item of source) {
    target.add(item);
  }
};

const mergeMaxMap = (target: Map<string, number>, source: ReadonlyMap<string, number>): void => {
  for (const [id, value] of source) {
    const prev = target.get(id) ?? 0;
    if (value > prev) {
      target.set(id, value);
    }
  }
};

const mergeCountMap = (target: Map<string, number>, source: ReadonlyMap<string, number>): void => {
  for (const [id, count] of source) {
    target.set(id, (target.get(id) ?? 0) + count);
  }
};

const mergeWorldMaps = (target: WorldSources, src: WorldSources): void => {
  for (const [id, cap] of src.finiteItemCaps) {
    addFiniteCap(target.finiteItemCaps, id, cap);
  }
  for (const [id, damaged] of src.damagedItemCaps) {
    recordDamagedItem(target.damagedItemCaps, id, damaged.count, damaged.minCondition);
  }
  for (const [liquid, volume] of src.liquidVolumeMicrolitres) {
    addLiquidVolume(target.liquidVolumeMicrolitres, liquid, volume);
  }
  for (const [itemId, entries] of src.embeddedCraftedLiquids) {
    const list = target.embeddedCraftedLiquids.get(itemId) ?? [];
    list.push(...entries);
    target.embeddedCraftedLiquids.set(itemId, list);
  }
  mergeMaxMap(target.maxConsumableFill, src.maxConsumableFill);
  mergeCountMap(target.placedFurnitureCounts, src.placedFurnitureCounts);
  mergeCountMap(target.removableFurnitureCounts, src.removableFurnitureCounts);
  mergeCountMap(target.damagedFurnitureCounts, src.damagedFurnitureCounts);
  mergeCountMap(target.placedBoardingCounts, src.placedBoardingCounts);
};

const mergeSiteFragment = (target: WorldSources, env: ExtractionEnv, fragment: SiteWorldFragment): void => {
  const { world: src } = fragment;
  mergeSet(target.placed, src.placed);
  mergeSet(target.rolled, src.rolled);
  mergeSet(target.replenishingItems, src.replenishingItems);
  mergeSet(target.filledLiquids, src.filledLiquids);
  mergeSet(target.startCartridges, src.startCartridges);
  mergeSet(target.startCaseItems, src.startCaseItems);
  mergeSet(target.placedFurniture, src.placedFurniture);
  mergeSet(target.placedBoardings, src.placedBoardings);
  mergeSet(target.placedDoorLocks, src.placedDoorLocks);
  mergeSet(target.placedBlocks, src.placedBlocks);
  mergeSet(target.actorTypes, src.actorTypes);
  mergeSet(target.powerWorld.wiredGrids as Set<string>, src.powerWorld.wiredGrids);
  mergeWorldMaps(target, src);
  target.conditionallyRemovableFurniture.push(...src.conditionallyRemovableFurniture);
  (target.powerWorld.nodes as StaticPowerNode[]).push(...src.powerWorld.nodes);
  target.vehicles.push(...src.vehicles);
  if (src.hasSolidWorld) {
    (target as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }
  if (src.hasFires) {
    (target as { hasFires: boolean }).hasFires = true;
  }
  for (const [actorId, mixes] of fragment.actorOutfits) {
    const dest = env.actorOutfits.get(actorId) ?? new Set<string>();
    mergeSet(dest, mixes);
    env.actorOutfits.set(actorId, dest);
  }
  mergeSet(env.replenishingActors, fragment.replenishingActors);
};

const extractSiteWithMemo = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  env: ExtractionEnv,
  site: {
    readonly cacheKey: string | undefined;
    readonly run: (siteIndex: StaticReachabilityIndex, siteWorld: WorldSources, siteEnv: ExtractionEnv) => void;
  },
): void => {
  const { reuse, compiled } = env.leafResolver;
  if (!(reuse && site.cacheKey) || compiled || env.switchOverrides.size > 0) {
    site.run(index, world, env);
    return;
  }
  const fragment = reuse.run(index.registry, site.cacheKey, (reading): SiteWorldFragment => {
    touchStaticIndexSections(reading);
    const localWorld = createWorldAccumulator();
    const localEnv: ExtractionEnv = {
      leafResolver: { reuse, localSummaries: new Map() },
      memo: new Map(),
      actorOutfits: new Map(),
      replenishingActors: new Set(),
      switchOverrides: new Map(),
      placementCounter: { value: 0 },
      starts: [],
    };
    site.run(withIndexRegistry(index, reading), localWorld, localEnv);
    return {
      world: localWorld,
      actorOutfits: localEnv.actorOutfits,
      replenishingActors: localEnv.replenishingActors,
    };
  });
  mergeSiteFragment(world, env, fragment);
};

const extractScenarioSite = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ScenarioDef,
  env: ExtractionEnv,
): void => {
  if (scenario.kind === 'composedSite') {
    extractSiteWithMemo(index, world, env, {
      cacheKey: `reachability:site:composed:${scenario.id}`,
      run: (siteIndex, siteWorld, siteEnv) => {
        const current = siteIndex.registry.scenarios.get(scenario.id);
        if (current?.kind === 'composedSite') {
          extractComposedSiteSources(siteIndex, siteWorld, current, siteEnv);
        }
      },
    });
    return;
  }
  const hasStartPlacement = (env.starts ?? []).some((s) => s.site === scenario.id && s.placement !== undefined);
  extractSiteWithMemo(index, world, env, {
    cacheKey: hasStartPlacement ? undefined : `reachability:site:city:${scenario.id}`,
    run: (siteIndex, siteWorld, siteEnv) => {
      const current = siteIndex.registry.scenarios.get(scenario.id);
      if (current && current.kind !== 'composedSite') {
        extractCityScenarioSources(siteIndex, siteWorld, current, siteEnv);
      }
    },
  });
};

export const extractWorldSources = (index: StaticReachabilityIndex, scope: WorldExtractionScope = {}): WorldSources => {
  const { registry } = index;
  const world = createWorldAccumulator();
  const env: ExtractionEnv = {
    leafResolver: { compiled: scope.compiled, reuse: scope.reuse, localSummaries: new Map() },
    memo: new Map(),
    actorOutfits: new Map(),
    replenishingActors: new Set(),
    switchOverrides: buildSwitchOverrideMap(scope.starts),
    placementCounter: { value: 0 },
    starts: scope.starts,
  };

  const { layouts, scenarios } = collectSelectedSites(registry, scope);
  for (const layout of layouts) {
    extractSiteWithMemo(index, world, env, {
      cacheKey: `reachability:site:layout:${layout.id}`,
      run: (siteIndex, siteWorld, siteEnv) => {
        const current = siteIndex.registry.layouts.get(layout.id);
        if (current) {
          extractLayoutSources(siteIndex, siteWorld, current, siteEnv);
        }
      },
    });
  }
  for (const scenario of scenarios) {
    extractScenarioSite(index, world, scenario, env);
  }
  if (wantsBuiltinSite(registry, scope, 'city')) {
    extractSiteWithMemo(index, world, env, {
      cacheKey: 'reachability:site:stressCity',
      run: (siteIndex, siteWorld, siteEnv) => extractStressCitySources(siteIndex, siteWorld, siteEnv),
    });
  }
  if (wantsBuiltinSite(registry, scope, 'forest')) {
    addNaturalPaletteBlocks(registry, world, { includeTrees: true });
    (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }

  addStartKitSources(index, world, scope.starts, scope.items);
  finalizeWorldSources(index, world, env);
  return world;
};

// ---- Guaranteed structural floor extraction (zero random loot, recursive intersection) ----

interface GuaranteedBundle {
  readonly items: Map<string, number>;
  readonly nonEssentialRemovableFurniture: Map<string, number>;
  readonly allFurniture: Map<string, number>;
  readonly boardings: Map<string, number>;
  readonly filledLiquids: Set<string>;
  readonly liquidVolumeMicrolitres: Map<string, number>;
  readonly maxConsumableFill: Map<string, number>;
}

interface GuaranteedWalkEnv {
  readonly index: StaticReachabilityIndex;
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, GuaranteedBundle>;
  readonly activeStack: Set<string>;
}

const emptyBundle = (): GuaranteedBundle => ({
  items: new Map(),
  nonEssentialRemovableFurniture: new Map(),
  allFurniture: new Map(),
  boardings: new Map(),
  filledLiquids: new Set(),
  liquidVolumeMicrolitres: new Map(),
  maxConsumableFill: new Map(),
});

const unionBundles = (bundles: readonly GuaranteedBundle[]): GuaranteedBundle => {
  const out = emptyBundle();
  for (const bundle of bundles) {
    mergeCountMap(out.items, bundle.items);
    mergeCountMap(out.nonEssentialRemovableFurniture, bundle.nonEssentialRemovableFurniture);
    mergeCountMap(out.allFurniture, bundle.allFurniture);
    mergeCountMap(out.boardings, bundle.boardings);
    mergeSet(out.filledLiquids, bundle.filledLiquids);
    for (const [liquid, vol] of bundle.liquidVolumeMicrolitres) {
      addLiquidVolume(out.liquidVolumeMicrolitres, liquid, vol);
    }
    mergeMaxMap(out.maxConsumableFill, bundle.maxConsumableFill);
  }
  return out;
};

const intersectCountMaps = (maps: readonly ReadonlyMap<string, number>[]): Map<string, number> => {
  if (maps.length === 0) {
    return new Map();
  }
  const result = new Map<string, number>();
  for (const [id, firstCount] of maps[0]!) {
    let minCount = firstCount;
    let presentInAll = true;
    for (const other of maps.slice(1)) {
      const otherCount = other.get(id);
      if (otherCount === undefined || otherCount <= 0) {
        presentInAll = false;
        break;
      }
      if (otherCount < minCount) {
        minCount = otherCount;
      }
    }
    if (presentInAll && minCount > 0) {
      result.set(id, minCount);
    }
  }
  return result;
};

const intersectSets = (sets: readonly ReadonlySet<string>[]): Set<string> => {
  if (sets.length === 0) {
    return new Set();
  }
  const result = new Set(sets[0]!);
  for (const other of sets.slice(1)) {
    for (const entry of result) {
      if (!other.has(entry)) {
        result.delete(entry);
      }
    }
  }
  return result;
};

const intersectBundles = (bundles: readonly GuaranteedBundle[]): GuaranteedBundle => {
  if (bundles.length === 0) {
    return emptyBundle();
  }
  if (bundles.length === 1) {
    return bundles[0]!;
  }
  return {
    items: intersectCountMaps(bundles.map((bundle) => bundle.items)),
    nonEssentialRemovableFurniture: intersectCountMaps(bundles.map((bundle) => bundle.nonEssentialRemovableFurniture)),
    allFurniture: intersectCountMaps(bundles.map((bundle) => bundle.allFurniture)),
    boardings: intersectCountMaps(bundles.map((bundle) => bundle.boardings)),
    filledLiquids: intersectSets(bundles.map((bundle) => bundle.filledLiquids)),
    liquidVolumeMicrolitres: intersectCountMaps(bundles.map((bundle) => bundle.liquidVolumeMicrolitres)),
    maxConsumableFill: intersectCountMaps(bundles.map((bundle) => bundle.maxConsumableFill)),
  };
};

const addGuaranteedDefaultFitted = (params: {
  readonly index: StaticReachabilityIndex;
  readonly bundle: GuaranteedBundle;
  readonly row: FixedLootItemDef;
  readonly def: NonNullable<ReturnType<Registry['items']['get']>>;
  readonly count: number;
}): void => {
  const { index, bundle, row, def, count } = params;
  const { registry } = index;
  const skipped = new Set(Object.keys(row.fitted ?? {}));
  for (const childId of Object.values(row.fitted ?? {})) {
    addFiniteCap(bundle.items, childId, count);
    noteConsumableFill(registry, bundle.maxConsumableFill, childId, row.charge ?? 1);
  }
  for (const fitted of index.defaultFittedByItem.get(row.item) ?? []) {
    if (!skipped.has(fitted.slot)) {
      addFiniteCap(bundle.items, fitted.item, count);
      noteConsumableFill(registry, bundle.maxConsumableFill, fitted.item, row.charge ?? 1);
    }
  }
  const comesWith = def.consumableSlot?.comesWith;
  if (comesWith !== undefined && !skipped.has(CONSUMABLE_SLOT)) {
    addFiniteCap(bundle.items, comesWith, count);
    noteConsumableFill(registry, bundle.maxConsumableFill, comesWith, row.charge ?? 1);
  }
};

const addGuaranteedFixedRow = (
  index: StaticReachabilityIndex,
  bundle: GuaranteedBundle,
  row: FixedLootItemDef,
  context: LootContext,
): void => {
  const { registry } = index;
  const def = registry.items.get(row.item);
  if (!def || placedTypeIssue(registry, row.item, context, row.fitted) !== undefined) {
    return;
  }
  const holder = spawnHolder(registry, row.item, row.loose);
  const perHolder = resolveHolderUnitCount(def, holder, row.fill);
  const holderCount = row.count ?? 1;
  const cap = holderCount * perHolder;
  addFiniteCap(bundle.items, row.item, cap);
  noteConsumableFill(registry, bundle.maxConsumableFill, row.item, row.charge ?? 1);
  if (holder !== undefined) {
    addFiniteCap(bundle.items, holder, holderCount);
  }
  if (row.liquidContents === undefined) {
    const { vessel } = def;
    if (vessel?.initialContents.kind === 'filled' && vessel.initialContents.volumeMicrolitres > 0) {
      bundle.filledLiquids.add(vessel.initialContents.liquid);
      addLiquidVolume(
        bundle.liquidVolumeMicrolitres,
        vessel.initialContents.liquid,
        vessel.initialContents.volumeMicrolitres * cap,
      );
    }
  } else if (row.liquidContents.kind === 'filled' && row.liquidContents.volumeMicrolitres > 0) {
    bundle.filledLiquids.add(row.liquidContents.liquid);
    addLiquidVolume(
      bundle.liquidVolumeMicrolitres,
      row.liquidContents.liquid,
      row.liquidContents.volumeMicrolitres * cap,
    );
  }
  addGuaranteedDefaultFitted({ index, bundle, row, def, count: cap });
  // Only deterministic authored cartridges/loads count as guaranteed; rolled magazine loads do not.
  if (row.cartridge !== undefined && (row.load ?? 0) > 0) {
    addFiniteCap(bundle.items, row.cartridge, row.load! * holderCount);
  }
};

const addGuaranteedPieceToBundle = (params: {
  readonly index: StaticReachabilityIndex;
  readonly bundle: GuaranteedBundle;
  readonly piece: TemplatePieceSummary;
  readonly buildingLootContext: LootContext;
  readonly removable: boolean;
}): void => {
  const { index, bundle, piece, buildingLootContext, removable } = params;
  bundle.allFurniture.set(piece.furniture, (bundle.allFurniture.get(piece.furniture) ?? 0) + 1);
  if (removable && !isEssentialShelterPiece(index.registry, piece)) {
    bundle.nonEssentialRemovableFurniture.set(
      piece.furniture,
      (bundle.nonEssentialRemovableFurniture.get(piece.furniture) ?? 0) + 1,
    );
  }
  if (piece.boardingType !== undefined) {
    bundle.boardings.set(piece.boardingType, (bundle.boardings.get(piece.boardingType) ?? 0) + 1);
  }
  const baseContext = withLootDepth(buildingLootContext, piece.lootDepth);
  const pointContext: LootContext =
    piece.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...piece.lootUsage] };
  for (const row of piece.items ?? []) {
    addGuaranteedFixedRow(index, bundle, row, pointContext);
  }
};

const guaranteedLeafBundle = (
  index: StaticReachabilityIndex,
  summary: TemplateSummary,
  buildingLootContext: LootContext,
): GuaranteedBundle => {
  const bundle = emptyBundle();
  const removals = evaluatePieceRemovability(index.registry, summary.pieces);
  for (const [i, piece] of summary.pieces.entries()) {
    const status = removals[i]!;
    addGuaranteedPieceToBundle({
      index,
      bundle,
      piece,
      buildingLootContext,
      removable: status.removable && status.takeApartBlockers.length === 0,
    });
  }
  for (const point of summary.groundLoot) {
    if (point.supply.kind !== 'fixed') {
      continue;
    }
    const baseContext = withLootDepth(buildingLootContext, point.lootDepth);
    const pointContext: LootContext =
      point.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...point.lootUsage] };
    for (const row of point.supply.items) {
      addGuaranteedFixedRow(index, bundle, row, pointContext);
    }
  }
  return bundle;
};

interface GuaranteedTarget {
  readonly rootId: string;
  readonly style: string | undefined;
  readonly buildingLootContext: LootContext;
  readonly odds: AftermathOdds | undefined;
}

const guaranteedSourceBundle = (env: GuaranteedWalkEnv, target: GuaranteedTarget): GuaranteedBundle => {
  const { rootId, style, buildingLootContext, odds } = target;
  const key = `${rootId}\0${style ?? ''}\0${contextKey(buildingLootContext)}\0${aftermathOddsKey(odds)}`;
  const cached = env.memo.get(key);
  if (cached) {
    return cached;
  }
  if (env.activeStack.has(rootId)) {
    return emptyBundle();
  }
  env.activeStack.add(rootId);
  const summary = resolveLeafSummary(env.index, rootId, style, env.leafResolver);
  const result = summary
    ? guaranteedLeafBundle(env.index, summary, buildingLootContext)
    : guaranteedAssemblyBundle(env, target);
  env.activeStack.delete(rootId);
  env.memo.set(key, result);
  return result;
};

const guaranteedAssemblyBundle = (env: GuaranteedWalkEnv, target: GuaranteedTarget): GuaranteedBundle => {
  const { rootId, style, buildingLootContext, odds } = target;
  const { registry } = env.index;
  const assembly = registry.mapAssemblies.get(rootId);
  if (!assembly) {
    return emptyBundle();
  }
  const nextOdds = innerAftermathOdds(odds, assembly.aftermathOdds);
  const childContext =
    assembly.lootContext.lowerTiers === true
      ? withLootDepth(buildingLootContext, lootDepthOf(assembly.lootContext))
      : buildingLootContext;
  const slotBundles: GuaranteedBundle[] = [];
  for (const slot of assembly.slots) {
    const admitted = kitSlotChoices(registry, slot).filter((choice) => aftermathWeight(registry, choice, nextOdds) > 0);
    const choiceBundles = admitted.map((choice) =>
      guaranteedSourceBundle(env, {
        rootId: choice.ref.id,
        style: choice.ref.style ?? style,
        buildingLootContext: childContext,
        odds: nextOdds,
      }),
    );
    slotBundles.push(intersectBundles(choiceBundles));
  }
  for (const join of assembly.joins) {
    slotBundles.push(
      guaranteedSourceBundle(env, {
        rootId: join.seam.piece,
        style,
        buildingLootContext: childContext,
        odds: nextOdds,
      }),
    );
  }
  return unionBundles(slotBundles);
};

const guaranteedPoolOrTemplateBundle = (
  env: GuaranteedWalkEnv,
  source: { readonly template?: string | undefined; readonly pool?: string | undefined },
  siteContext: LootContext,
  odds: AftermathOdds | undefined,
): GuaranteedBundle => {
  const { registry } = env.index;
  const resolveOne = (id: string, style?: string): GuaranteedBundle => {
    const rootCtx = rootLootContextOf(registry, id) ?? siteContext;
    return guaranteedSourceBundle(env, {
      rootId: id,
      style,
      buildingLootContext: { usage: rootCtx.usage, tier: siteContext.tier },
      odds,
    });
  };
  if (source.template !== undefined) {
    return resolveOne(source.template);
  }
  return intersectBundles(
    addPoolBuildingSources(registry, source.pool!).map((choice) => resolveOne(choice.id, choice.style)),
  );
};

const mergeGuaranteedBundleIntoWorld = (world: WorldSources, guaranteed: GuaranteedBundle): void => {
  for (const [item, count] of guaranteed.items) {
    world.placed.add(item);
    addFiniteCap(world.finiteItemCaps, item, count);
  }
  for (const liquid of guaranteed.filledLiquids) {
    world.filledLiquids.add(liquid);
  }
  for (const [liquid, vol] of guaranteed.liquidVolumeMicrolitres) {
    addLiquidVolume(world.liquidVolumeMicrolitres, liquid, vol);
  }
  mergeMaxMap(world.maxConsumableFill, guaranteed.maxConsumableFill);
  // Standing guaranteed furniture registers for workstations, while ONLY non-essential removable furniture
  // enters `removableFurnitureCounts` for take-apart recovery.
  for (const [furnitureId, count] of guaranteed.allFurniture) {
    world.placedFurniture.add(furnitureId);
    world.placedFurnitureCounts.set(furnitureId, (world.placedFurnitureCounts.get(furnitureId) ?? 0) + count);
  }
  for (const [furnitureId, count] of guaranteed.nonEssentialRemovableFurniture) {
    world.removableFurnitureCounts.set(furnitureId, (world.removableFurnitureCounts.get(furnitureId) ?? 0) + count);
  }
  for (const [boarding, count] of guaranteed.boardings) {
    world.placedBoardings.add(boarding);
    world.placedBoardingCounts.set(boarding, (world.placedBoardingCounts.get(boarding) ?? 0) + count);
  }
};

/**
 * Extracts only guaranteed, zero-random-loot, non-essential structural sources for a composed site:
 * - Walks ONLY `place` asks and `compound` asks with `(chance ?? 1) >= 1`.
 * - Recursively intersects positive-weight alternatives across BOTH assembly slots AND pool-backed asks/children.
 * - Excludes ALL random loot tables, actor loot/outfits, rolled magazine loads, probabilistic terrain/cover,
 *   unserviceable vehicle fittings, irremovable supporting pieces, and essential shelter pieces.
 */
export const extractGuaranteedComposedSite = (
  index: StaticReachabilityIndex,
  scenario: ComposedSiteDef,
  start: StartDef,
  options: {
    readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
    readonly reuse?: RegistryReadMemo | undefined;
  } = {},
): WorldSources => {
  const { registry } = index;
  const world = createWorldAccumulator();
  const env: GuaranteedWalkEnv = {
    index,
    leafResolver: { compiled: options.compiled, reuse: options.reuse, localSummaries: new Map() },
    memo: new Map(),
    activeStack: new Set(),
  };
  const askBundles: GuaranteedBundle[] = [];

  for (const ask of scenario.asks) {
    if (ask.kind === 'place') {
      askBundles.push(guaranteedPoolOrTemplateBundle(env, ask, scenario.lootContext, scenario.aftermathOdds));
      for (const vehicle of ask.vehicles ?? []) {
        addVehiclePresence(index, world, vehicle);
      }
    } else if (ask.kind === 'compound' && (ask.chance ?? 1) >= 1) {
      const childBundles = ask.children.map((child) =>
        guaranteedPoolOrTemplateBundle(env, child, scenario.lootContext, scenario.aftermathOdds),
      );
      askBundles.push(unionBundles(childBundles));
    }
  }

  mergeGuaranteedBundleIntoWorld(world, unionBundles(askBundles));
  addStartKitSources(index, world, [start], undefined);
  for (const item of world.placed) {
    world.found.add(item);
  }
  for (const item of world.found) {
    if (registry.items.get(item)?.ammo) {
      world.startCartridges.add(item);
    }
  }
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  return world;
};
