// Unified upper-bound world walk (templates, assemblies, layouts, composed sites, cities, generated sites)
// and ClosureInput assembly.

import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from '../aftermathOdds.ts';
import { blocks, buildingSource, layoutBuildingSite, placementOf } from '../authoredPlacement.ts';
import { regionsThatMayHold, rulesThatCanWin } from '../baselineCover.ts';
import { claimed } from '../capabilities.ts';
import { lotChoices } from '../cityLots.ts';
import { benchmarkCityGrid, type CityGrid } from '../cityPlan.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import { fillCells } from '../composeFill.ts';
import type { Registry } from '../content.ts';
import type { Vec3 } from '../coords.ts';
import { profileSurfaces } from '../coverMix.ts';
import { bitLength, type Rational } from '../exactLinear.ts';
import { liftableFurniture } from '../furnitureMove.ts';
import { createFittedItemIndex } from '../items.ts';
import { type LootContext, type LootDepth, lootDepthOf, withLootDepth } from '../loot.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
import type { ComposedSiteDef } from '../schema/scenarios.ts';
import type { StartDef } from '../schema/starts.ts';
import type { CityScenarioDef, FixedLootOverrideDef, MapAssemblyDef, SiteLayoutDef } from '../schema.ts';
import { admittedChoices, cityRowDepth, frontFacingTurn, streetPropRows } from '../settlementPools.ts';
import { HORDE_MEMBERS, ordinarySpawnWeights, TEMPLATE_BLOCK_SIZE } from '../settlementSpawns.ts';
import { slotPlacement } from '../showroom.ts';
import { sitePalette } from '../sitePalette.ts';
import {
  type CompiledTemplate,
  footprint,
  kitSlotChoices,
  type Placement,
  placedBlockAt,
  stackTemplate,
  type Turn,
  templateEnvelope,
  templateResolves,
  unturned,
} from '../templates.ts';
import { TREE_SHAPES, type TreeShape } from '../treeShapes.ts';
import { densityFieldCanBePositive, scatterGrid } from '../vegetation.ts';
import {
  addEventRuleActorBounds,
  addOccupantDrawActorBounds,
  addWaveActorBounds,
  countSettlementStragglers,
  expandActorSourcesAndCombatFacts,
} from './actorBounds.ts';
import {
  type AuthoredPowerDeviceRecord,
  addActorToBounds,
  addAuthoredPowerDevice,
  addBlockToBounds,
  addCount,
  addPlacedToBounds,
  addVehicleToBounds,
  authoredDeviceCount,
  authoredPowerDeviceKey,
  boundPoolDraws,
  type CountBound,
  countMeetingThreshold,
  countToRational,
  createWorldBounds,
  findCountOverflow,
  isAblated,
  isZeroCount,
  MAX_COUNT_BITS,
  mergeWorldBounds,
  minCount,
  mulCount,
  type PoolChoiceBound,
  scaleWorldBounds,
  type WorldBounds,
} from './bounds.ts';
import type { ClosureInput } from './closure.ts';
import {
  collectItemThresholds,
  entityOrBlockRepairGap,
  itemRepairGap,
  repairOpportunitiesForGap,
  safeRepairCeiling,
} from './condition.ts';
import {
  emptyVesselStock,
  groundKind,
  housingPartStock,
  itemStock,
  liquidStock,
  placedStock,
  repairOpportunityStock,
  type Stock,
  stockKey,
  type Threshold,
  treeKind,
  ZERO_INCLUSIVE,
} from './contract.ts';
import {
  addFixedLootItemBounds,
  addGroundSupplyBounds,
  addPieceLootBounds,
  addStartKitBounds,
  type LootExtractionContext,
} from './lootBounds.ts';
import { buildOperations } from './operations.ts';
import { createPowerHook, extractHousingPartOps, slotHasInitialStock } from './power.ts';
import {
  getCompiledMapPiece,
  getCompiledTemplate,
  getGeneratorsByLiquid,
  isEssentialShelterPiece,
} from './staticIndex.ts';
import { extractVehicleSources, type VehicleRuntimeDescriptor } from './vehicleSources.ts';

export interface SiteFoldOptions {
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly memo?: RegistryReadMemo | undefined;
  readonly includeStartPlacement?: StartDef['placement'] | undefined;
  /** The `density` of each start on the site, where the caller knows which starts it folds for. */
  readonly startDensities?: readonly StartDef['density'][] | undefined;
}

export interface SiteFoldResult {
  readonly bounds: WorldBounds;
  readonly defaultOutfitMixes: Set<string>;
}

const GRID_TOKEN = '\0g';

interface SiteFoldCache {
  readonly folds: Map<string, WorldBounds>;
  readonly loot: Map<string, WorldBounds>;
  readonly pieces: Map<string, CompiledTemplate | undefined>;
  readonly templates: Map<string, CompiledTemplate | undefined>;
}

const createSiteFoldCache = (): SiteFoldCache => ({
  folds: new Map(),
  loot: new Map(),
  pieces: new Map(),
  templates: new Map(),
});

interface SiteFoldInternalOptions extends SiteFoldOptions {
  readonly cache: SiteFoldCache;
}

interface TemplateWalkParams {
  readonly lootContext?: LootContext | undefined;
  readonly siteTier?: LootContext['tier'] | undefined;
  readonly inheritedDepth?: LootDepth | undefined;
  readonly style?: string | undefined;
  readonly aftermathOdds?: AftermathOdds | undefined;
  readonly storeys?: number | undefined;
  readonly grid?: string | undefined;
  readonly wired?: boolean | undefined;
  readonly fixedLoot?: readonly FixedLootOverrideDef[] | undefined;
  readonly includeAuthoredMarkers: boolean;
  readonly includeApproachSurfaces?: 'all' | 'trail' | undefined;
  readonly outfitMix?: string | undefined;
  readonly origin: string;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly memo?: RegistryReadMemo | undefined;
  readonly cache?: SiteFoldCache | undefined;
}

const hasGridToken = (bounds: WorldBounds): boolean =>
  bounds.power.wiredGrids.has(GRID_TOKEN) ||
  [...bounds.power.authoredDevices.values()].some((dev) => dev.grid === GRID_TOKEN);

const remapPowerGrid = (bounds: WorldBounds, targetGrid: string): WorldBounds => {
  if (targetGrid === GRID_TOKEN || !hasGridToken(bounds)) {
    return bounds;
  }
  const wiredGrids = new Set([...bounds.power.wiredGrids].map((g) => (g === GRID_TOKEN ? targetGrid : g)));
  const authoredDevices = new Map<string, AuthoredPowerDeviceRecord>();
  for (const dev of bounds.power.authoredDevices.values()) {
    const remapped = dev.grid === GRID_TOKEN ? { ...dev, grid: targetGrid } : dev;
    const key = authoredPowerDeviceKey(remapped);
    const prev = authoredDevices.get(key);
    if (prev) {
      prev.count = addCount(authoredDeviceCount(prev), authoredDeviceCount(remapped));
    } else {
      authoredDevices.set(key, { ...remapped, id: key, count: authoredDeviceCount(remapped) });
    }
  }
  return { ...bounds, power: { authoredDevices, wiredGrids, hasWiredRegion: bounds.power.hasWiredRegion } };
};

const resolveBuildingLootContext = (params: TemplateWalkParams, rootCtx: LootContext): LootContext =>
  params.lootContext ?? (params.siteTier === undefined ? rootCtx : { usage: rootCtx.usage, tier: params.siteTier });

const withInheritedDepth = <T extends { readonly lootDepth?: LootDepth | undefined }>(
  entry: T,
  inheritedDepth: LootDepth | undefined,
): T =>
  entry.lootDepth === undefined && inheritedDepth !== undefined ? { ...entry, lootDepth: inheritedDepth } : entry;

const posKey = (pos: readonly [number, number, number]): string => `${pos[0]},${pos[1]},${pos[2]}`;

const serializeKeyPart = (value: unknown): string => JSON.stringify(value ?? null);

const withoutKey = (withoutSources?: ReadonlySet<string>): string =>
  withoutSources?.size ? [...withoutSources].sort(compareCodeUnits).join(',') : '';

/** Blocks the world makes as ground: they stand like any block, and they alone can be dug. */
const addGroundToBounds = (bounds: WorldBounds, block: string, count: CountBound, origin: string): void => {
  addBlockToBounds(bounds, block, count, origin);
  bounds.ground.set(block, addCount(bounds.ground.get(block) ?? 0, count));
};

const addNaturalPaletteBlocks = (
  view: Registry,
  bounds: WorldBounds,
  opts: {
    readonly origin: string;
    readonly includeTrees: boolean;
    readonly includeWater: boolean;
    /** Whether the terrain itself paves streets: a city's does, and a layout's paving is declared where it lies. */
    readonly pavedStreets?: boolean;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  if (!claimed(view.siteGeneration, 'authoredSite')) {
    return;
  }
  const palette = sitePalette(view);
  const ground: number[] = [palette.terrain.grass, palette.terrain.dirt, palette.terrain.rock, palette.terrain.sand];
  // Trees are stamped onto the ground, so they stand as blocks and are never dug.
  const standing: number[] = [];
  (opts.pavedStreets ? ground : standing).push(palette.paving);
  if (opts.includeWater) {
    ground.push(palette.terrain.water);
  }
  if (opts.includeTrees) {
    standing.push(palette.trees.trunk, palette.trees.branch, palette.trees.leaves);
    ground.push(palette.leafLitter);
  }
  const add = (ids: readonly number[], into: typeof addBlockToBounds | typeof addGroundToBounds): void => {
    for (const idx of ids) {
      const def = view.blocks[idx];
      if (def && !isAblated(opts.withoutSources, 'block', def.id)) {
        into(bounds, def.id, 'unbounded', opts.origin);
      }
    }
  };
  add(ground, addGroundToBounds);
  add(standing, addBlockToBounds);
};

const coverRulesHaveTrees = (
  view: Registry,
  cover: { readonly rules: readonly { readonly classes: readonly string[] }[] } | undefined,
): boolean => {
  if (!cover) {
    return false;
  }
  const gen = claimed(view.siteGeneration, 'authoredSite');
  if (!gen) {
    return false;
  }
  return cover.rules.some((rule) => rule.classes.some((cls) => (gen.vegetation.regionProfiles[cls]?.density ?? 0) > 0));
};

/**
 * At least as many ground cells as have their centres in [`start`, `end`) metres along one axis: every cell the span
 * touches, which may be one more at an edge off the grid. Subtracting half a cell to find the centres would round an
 * edge onto the grid and lose a cell the generator makes.
 */
const cellsAlong = (start: number, end: number): CountBound => {
  const cells = Math.ceil(end / TEMPLATE_BLOCK_SIZE) - Math.floor(start / TEMPLATE_BLOCK_SIZE);
  return Number.isSafeInteger(cells) ? cells : 'overflow';
};

/** The classes a site's relief rules can give. A rule that no seed or ground could bring to show does not count. */
const reliefWinners = (site: Pick<SiteLayoutDef, 'cover'>, hasWater: boolean): readonly string[] =>
  rulesThatCanWin(site.cover?.rules ?? [], hasWater).flatMap(({ classes }) => classes);

/**
 * The blocks cover classes can put on top, as `packages/engine/src/core/terrainEvaluator.ts`,
 * `createTerrainEvaluator`, chooses them.
 */
const coverSurfaces = (view: Registry, classes: readonly string[]): ReadonlySet<string> => {
  const profiles = claimed(view.siteGeneration, 'authoredSite')?.vegetation.regionProfiles;
  return new Set(
    classes.flatMap((id) => {
      const profile = profiles?.[id];
      return profile ? profileSurfaces(profile) : [];
    }),
  );
};

/**
 * Cover is only ever the top block of a ground cell, so each surface is bounded by the site's ground cells, whatever
 * outranks cover in some of them.
 */
const addCoverBlocks = (
  view: Registry,
  bounds: WorldBounds,
  site: Pick<SiteLayoutDef, 'bounds' | 'woodlands' | 'cover'>,
  opts: {
    readonly origin: string;
    readonly hasWater: boolean;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  const cells = mulCount(cellsAlong(site.bounds.x0, site.bounds.x1), cellsAlong(site.bounds.z0, site.bounds.z1));
  const classes = [...site.woodlands.map(({ profile }) => profile), ...reliefWinners(site, opts.hasWater)];
  for (const id of coverSurfaces(view, classes)) {
    if (!isAblated(opts.withoutSources, 'block', id)) {
      addGroundToBounds(bounds, id, cells, opts.origin);
    }
  }
};

/** The shapes a planted plan may draw: its woodlands', its cover classes' and, between them, open ground's. */
const plantedShapes = (view: Registry, plan: Pick<SiteLayoutDef, 'woodlands' | 'cover'>): ReadonlySet<TreeShape> => {
  const vegetation = claimed(view.siteGeneration, 'authoredSite')?.vegetation;
  if (!(vegetation && densityFieldCanBePositive(vegetation.forestDensityField))) {
    return new Set();
  }
  const classes = [
    ...plan.woodlands.map(({ profile }) => profile),
    ...(plan.cover?.rules.flatMap((rule) => rule.classes) ?? []),
  ];
  return new Set([
    ...(vegetation.openDensity > 0 ? vegetation.openTreeMix : []),
    ...classes.flatMap((id) => {
      const profile = vegetation.regionProfiles[id];
      return profile && profile.density > 0 ? profile.treeMix : [];
    }),
  ]);
};

/**
 * A scatter stands one tree at most in each grid cell whatever its shape, so the shapes share one stock of trees and
 * are never summed. Roads, lots and seeded draws only lower the count.
 */
const addTreeStocks = (
  view: Registry,
  bounds: WorldBounds,
  planting: {
    readonly area: SiteLayoutDef['bounds'];
    readonly shapes: ReadonlySet<TreeShape>;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  const generation = claimed(view.siteGeneration, 'authoredSite');
  const { area, shapes, withoutSources } = planting;
  if (!generation || shapes.size === 0) {
    return;
  }
  if (isAblated(withoutSources, 'block', view.blocks[sitePalette(view).trees.trunk]!.id)) {
    return;
  }
  // In blocks, as the generators walk it.
  const inBlocks = (metres: number): number => metres / TEMPLATE_BLOCK_SIZE;
  const { count } = scatterGrid(
    { x0: inBlocks(area.x0), x1: inBlocks(area.x1), z0: inBlocks(area.z0), z1: inBlocks(area.z1) },
    inBlocks(generation.vegetation.treeCellMetres),
  );
  for (const kind of [treeKind(), ...[...shapes].map((shape) => treeKind(shape))]) {
    bounds.trees.set(kind, addCount(bounds.trees.get(kind) ?? 0, count));
  }
};

const foldSingleTemplatePiece = (params: {
  readonly view: Registry;
  readonly piece: CompiledTemplate['pieces'][number];
  readonly effectiveGrid: string;
  readonly bounds: WorldBounds;
  readonly walkParams: TemplateWalkParams;
  readonly override: FixedLootOverrideDef | undefined;
  readonly buildingLootContext: LootContext;
}): void => {
  const { view, piece, effectiveGrid, bounds, walkParams, override, buildingLootContext } = params;
  const lootCtx: LootExtractionContext = {
    registry: view,
    withoutSources: walkParams.withoutSources,
    lootCache: walkParams.cache?.loot,
  };
  const def = view.furniture.get(piece.furniture);
  if (!isAblated(walkParams.withoutSources, 'furniture', piece.furniture)) {
    const removable = def !== undefined && (def.takeApart !== undefined || (!piece.fixed && liftableFurniture(def)));
    addPlacedToBounds(bounds, {
      furniture: piece.furniture,
      count: 1,
      removable,
      nonEssential: !isEssentialShelterPiece(view, piece),
      wear: piece.wear,
      lockId: piece.lock?.id,
      lockedLockId: piece.lock?.locked ? piece.lock.id : undefined,
      boardingType: piece.boarding?.type,
      spillDamageKind: piece.spill?.damageKind,
      origin: walkParams.origin,
    });
    if (def?.power) {
      addAuthoredPowerDevice(bounds, {
        furniture: piece.furniture,
        grid: effectiveGrid,
        unwired: walkParams.wired === false,
        stored: piece.stored,
        wear: piece.wear ?? 0,
        fixed: piece.fixed === true,
        count: 1,
        origin: walkParams.origin,
      });
    }
  }
  addPieceLootBounds(lootCtx, bounds, withInheritedDepth(piece, walkParams.inheritedDepth), {
    baseContext: buildingLootContext,
    override,
    origin: walkParams.origin,
  });
};

const foldTemplatePieces = (
  view: Registry,
  compiled: CompiledTemplate,
  bounds: WorldBounds,
  params: TemplateWalkParams,
): void => {
  const overrideByPos = new Map<string, FixedLootOverrideDef>();
  for (const ov of params.fixedLoot ?? []) {
    overrideByPos.set(posKey(ov.at), ov);
  }
  const effectiveGrid = params.grid ?? `template:${compiled.id}`;
  const buildingLootContext = resolveBuildingLootContext(params, compiled.lootContext);
  for (const piece of compiled.pieces) {
    foldSingleTemplatePiece({
      view,
      piece,
      effectiveGrid,
      bounds,
      walkParams: params,
      override: overrideByPos.get(posKey(piece.pos)),
      buildingLootContext,
    });
  }
};

const foldTemplateBlocks = (
  view: Registry,
  compiled: CompiledTemplate,
  bounds: WorldBounds,
  params: TemplateWalkParams,
): void => {
  const blockCounts = new Map<number, number>();
  for (let idx = 0; idx < compiled.blocks.length; idx += 1) {
    if (compiled.ground?.[idx] === 1) {
      continue;
    }
    const bId = compiled.blocks[idx]!;
    if (bId !== 0) {
      blockCounts.set(bId, (blockCounts.get(bId) ?? 0) + 1);
    }
  }
  for (const [bId, cnt] of blockCounts) {
    const blockDef = view.blocks[bId];
    if (blockDef && !isAblated(params.withoutSources, 'block', blockDef.id)) {
      addBlockToBounds(bounds, blockDef.id, cnt, params.origin);
    }
  }
};

const addApproachSurface = (
  approach: { readonly kind: 'trail' | 'steps'; readonly surface: string } | undefined,
  bounds: WorldBounds,
  params: TemplateWalkParams,
): void => {
  if (
    approach &&
    (params.includeApproachSurfaces === 'all' ||
      (params.includeApproachSurfaces === 'trail' && approach.kind === 'trail')) &&
    !isAblated(params.withoutSources, 'block', approach.surface)
  ) {
    addGroundToBounds(bounds, approach.surface, 'unbounded', `${params.origin}:approach`);
  }
};

const foldCompiledTemplate = (view: Registry, compiled: CompiledTemplate, params: TemplateWalkParams): WorldBounds => {
  const bounds = createWorldBounds();
  const lootCtx: LootExtractionContext = {
    registry: view,
    withoutSources: params.withoutSources,
    lootCache: params.cache?.loot,
  };
  const effectiveGrid = params.grid ?? `template:${compiled.id}`;
  if (params.wired !== false) {
    bounds.power.wiredGrids.add(effectiveGrid);
    (bounds.power as { hasWiredRegion: boolean }).hasWiredRegion = true;
  }
  foldTemplatePieces(view, compiled, bounds, params);
  const baseContext = resolveBuildingLootContext(params, compiled.lootContext);
  for (const gl of compiled.groundLoot ?? []) {
    const usage = gl.lootUsage ?? baseContext.usage;
    const glContext = withLootDepth({ ...baseContext, usage }, gl.lootDepth ?? params.inheritedDepth);
    addGroundSupplyBounds(lootCtx, bounds, gl.supply, { context: glContext, origin: params.origin });
  }
  if (params.includeAuthoredMarkers) {
    for (const spawn of compiled.spawns) {
      if (spawn.chance > 0) {
        addActorToBounds(bounds, spawn.actor, 1, spawn.outfitMix ?? params.outfitMix);
      }
    }
  }
  for (const veh of compiled.vehicles ?? []) {
    addVehicleToBounds(bounds, veh, 1);
  }
  foldTemplateBlocks(view, compiled, bounds, params);
  addApproachSurface(compiled.access?.approach, bounds, params);
  return bounds;
};

const addAssemblyFixedLoot = (
  view: Registry,
  out: WorldBounds,
  opts: {
    readonly params: TemplateWalkParams;
    readonly resolvedContext: LootContext;
    readonly childDepth: TemplateWalkParams['inheritedDepth'];
  },
): void => {
  const { params, resolvedContext, childDepth } = opts;
  if (!params.fixedLoot?.length) {
    return;
  }
  const lootCtx: LootExtractionContext = {
    registry: view,
    withoutSources: params.withoutSources,
    lootCache: params.cache?.loot,
  };
  for (const ov of params.fixedLoot) {
    const usage = ov.lootUsage ?? resolvedContext.usage;
    const ovContext = withLootDepth({ ...resolvedContext, usage }, childDepth, ov.lootTier);
    for (const row of ov.items ?? []) {
      addFixedLootItemBounds(lootCtx, out, row, { context: ovContext, origin: params.origin });
    }
  }
};

const foldMapAssembly = (
  view: Registry,
  assembly: NonNullable<ReturnType<Registry['mapAssemblies']['get']>>,
  opts: {
    readonly effectiveStyle: string | undefined;
    readonly params: TemplateWalkParams;
    readonly ancestors: readonly string[];
    readonly cycle?: { hit: boolean } | undefined;
  },
): WorldBounds => {
  const { effectiveStyle, params, ancestors, cycle } = opts;
  const out = createWorldBounds();
  const effectiveGrid = params.grid ?? `assembly:${assembly.id}`;
  if (params.wired !== false) {
    out.power.wiredGrids.add(effectiveGrid);
    (out.power as { hasWiredRegion: boolean }).hasWiredRegion = true;
  }
  const childOdds = innerAftermathOdds(params.aftermathOdds, assembly.aftermathOdds);
  const resolvedContext = resolveBuildingLootContext(params, assembly.lootContext);
  const childDepth =
    assembly.lootContext.lowerTiers === true ? lootDepthOf(assembly.lootContext) : params.inheritedDepth;
  const nextAncestors = [...ancestors, assembly.id];

  for (const slot of assembly.slots) {
    const slotBounds = createWorldBounds();
    for (const choice of kitSlotChoices(view, slot)) {
      if (aftermathWeight(view, choice, childOdds) <= 0) {
        continue;
      }
      const branch = foldTemplateOrAssembly(
        view,
        { kind: choice.ref.kind, id: choice.ref.id, style: choice.ref.style ?? effectiveStyle },
        {
          ...params,
          lootContext: resolvedContext,
          siteTier: undefined,
          inheritedDepth: childDepth,
          aftermathOdds: childOdds,
          storeys: 1,
          grid: effectiveGrid,
          fixedLoot: undefined,
          origin: `mapAssemblies:${assembly.id}:${slot.id}`,
        },
        { ancestors: nextAncestors, cycle },
      );
      mergeWorldBounds(slotBounds, branch, 'max');
    }
    mergeWorldBounds(out, slotBounds, 'add');
  }
  for (const join of assembly.joins) {
    const seam = foldTemplateOrAssembly(
      view,
      { kind: 'piece', id: join.seam.piece, style: effectiveStyle },
      {
        ...params,
        lootContext: resolvedContext,
        siteTier: undefined,
        inheritedDepth: childDepth,
        aftermathOdds: childOdds,
        storeys: 1,
        grid: effectiveGrid,
        fixedLoot: undefined,
        origin: `mapAssemblies:${assembly.id}:seam_${join.id}`,
      },
      { ancestors: nextAncestors, cycle },
    );
    mergeWorldBounds(out, seam, 'add');
  }
  addAssemblyFixedLoot(view, out, { params, resolvedContext, childDepth });
  addApproachSurface(assembly.access?.approach, out, params);
  return out;
};

const cachedCompiledPiece = (
  view: Registry,
  pieceId: string,
  styleId: string | undefined,
  params: TemplateWalkParams,
): CompiledTemplate | undefined => {
  const key = `${pieceId}@${styleId ?? ''}`;
  if (params.cache?.pieces.has(key)) {
    return params.cache.pieces.get(key);
  }
  const compiled = getCompiledMapPiece(view, pieceId, styleId, params.memo);
  params.cache?.pieces.set(key, compiled);
  return compiled;
};

const cachedCompiledTemplate = (
  view: Registry,
  templateId: string,
  params: TemplateWalkParams,
): CompiledTemplate | undefined => {
  if (params.cache?.templates.has(templateId)) {
    return params.cache.templates.get(templateId);
  }
  const compiled = getCompiledTemplate(view, templateId, params.memo);
  params.cache?.templates.set(templateId, compiled);
  return compiled;
};

interface AssemblyWalkState {
  readonly ancestors: readonly string[];
  readonly cycle?: { hit: boolean } | undefined;
}

const foldCacheKey = (
  ref: { readonly kind: 'template' | 'assembly' | 'piece'; readonly id: string; readonly style?: string | undefined },
  params: TemplateWalkParams,
): string | undefined => {
  if (!params.cache || params.fixedLoot?.length) {
    return undefined;
  }
  const style = ref.style ?? params.style ?? '';
  const wired = params.wired === false ? '0' : '1';
  const markers = params.includeAuthoredMarkers ? '1' : '0';
  const hasGrid = params.grid === undefined ? '0' : '1';
  const approach = params.includeApproachSurfaces ?? '';
  return `${ref.kind}:${ref.id}:${style}:${params.storeys ?? 1}:${hasGrid}:${wired}:${markers}:${approach}:${params.outfitMix ?? ''}:${serializeKeyPart(params.lootContext)}:${params.siteTier ?? ''}:${serializeKeyPart(params.inheritedDepth)}:${serializeKeyPart(params.aftermathOdds)}`;
};

const foldResolvedTemplate = (view: Registry, id: string, params: TemplateWalkParams): WorldBounds | undefined => {
  const tplDef = view.templates.get(id);
  if (!(tplDef && templateResolves(view, tplDef))) {
    return undefined;
  }
  const base = cachedCompiledTemplate(view, id, params);
  const storeys = Math.max(1, params.storeys ?? 1);
  return base
    ? foldCompiledTemplate(view, storeys > 1 ? stackTemplate(base, storeys) : base, params)
    : createWorldBounds();
};

const computeTemplateOrAssembly = (
  view: Registry,
  ref: { readonly kind: 'template' | 'assembly' | 'piece'; readonly id: string; readonly style?: string | undefined },
  params: TemplateWalkParams,
  state: AssemblyWalkState,
): WorldBounds => {
  const effectiveStyle = ref.style ?? params.style;
  if (ref.kind === 'piece') {
    const compiled = cachedCompiledPiece(view, ref.id, effectiveStyle, params);
    return compiled ? foldCompiledTemplate(view, compiled, params) : createWorldBounds();
  }
  if (ref.kind === 'template') {
    const resolved = foldResolvedTemplate(view, ref.id, params);
    if (resolved) {
      return resolved;
    }
  }
  const assembly = view.mapAssemblies.get(ref.id);
  if (!assembly) {
    return createWorldBounds();
  }
  if (state.ancestors.includes(assembly.id)) {
    if (state.cycle) {
      state.cycle.hit = true;
    }
    return createWorldBounds();
  }
  return foldMapAssembly(view, assembly, { effectiveStyle, params, ancestors: state.ancestors, cycle: state.cycle });
};

const foldTemplateOrAssembly = (
  registry: Registry,
  ref: { readonly kind: 'template' | 'assembly' | 'piece'; readonly id: string; readonly style?: string | undefined },
  params: TemplateWalkParams,
  state: AssemblyWalkState = { ancestors: [] },
): WorldBounds => {
  const cacheKey = foldCacheKey(ref, params);
  const remap = cacheKey !== undefined && params.grid !== undefined;
  const cached = cacheKey ? params.cache!.folds.get(cacheKey) : undefined;
  if (cached) {
    return remap ? remapPowerGrid(cached, params.grid!) : cached;
  }
  const canonicalParams = remap ? { ...params, grid: GRID_TOKEN } : params;
  const childCycle = { hit: false };
  const result = computeTemplateOrAssembly(registry, ref, canonicalParams, {
    ancestors: state.ancestors,
    cycle: childCycle,
  });
  if (childCycle.hit && state.cycle) {
    state.cycle.hit = true;
  } else if (!childCycle.hit && cacheKey) {
    params.cache!.folds.set(cacheKey, result);
  }
  return remap ? remapPowerGrid(result, params.grid!) : result;
};

const buildingKind = (view: Registry, id: string): 'template' | 'assembly' | undefined => {
  if (view.templates.has(id)) {
    return 'template';
  }
  if (view.mapAssemblies.has(id)) {
    return 'assembly';
  }
  return undefined;
};

const foldBuildingId = (view: Registry, id: string, params: TemplateWalkParams): WorldBounds => {
  const kind = buildingKind(view, id);
  return kind ? foldTemplateOrAssembly(view, { kind, id, style: params.style }, params) : createWorldBounds();
};

const foldLayoutShowroom = (
  view: Registry,
  layout: SiteLayoutDef,
  bounds: WorldBounds,
  opts: SiteFoldInternalOptions,
): void => {
  if (!layout.showroom) {
    return;
  }
  const origin = `siteLayouts:${layout.id}`;
  const sp = slotPlacement(view, layout);
  if (sp) {
    const part = foldCompiledTemplate(view, sp.template, {
      lootContext: layout.lootContext,
      grid: layout.showroom.grid ?? `layout:${layout.id}:showroom`,
      wired: true,
      includeAuthoredMarkers: false,
      origin: `${origin}:showroom`,
      withoutSources: opts.withoutSources,
      memo: opts.memo,
      cache: opts.cache,
    });
    mergeWorldBounds(bounds, part, 'add');
  }
  if (!layout.showroom.catalogue || view.catalogueRows.size === 0) {
    return;
  }
  for (const row of view.catalogueRows.values()) {
    for (const furn of row.furniture) {
      if (!isAblated(opts.withoutSources, 'furniture', furn)) {
        addPlacedToBounds(bounds, {
          furniture: furn,
          count: 1,
          removable: true,
          nonEssential: !isEssentialShelterPiece(view, { furniture: furn }),
          origin: `${origin}:catalogue`,
        });
      }
    }
  }
  if (!isAblated(opts.withoutSources, 'block', layout.showroom.catalogue.floor)) {
    addGroundToBounds(bounds, layout.showroom.catalogue.floor, 'unbounded', `${origin}:catalogue`);
  }
};

const foldLayoutActorsAndVehicles = (view: Registry, layout: SiteLayoutDef, bounds: WorldBounds): void => {
  for (const veh of layout.vehicles ?? []) {
    addVehicleToBounds(bounds, veh, 1);
  }
  for (const actor of layout.actors) {
    if ((actor.chance ?? 1) > 0) {
      addActorToBounds(bounds, actor.type, 1, actor.outfitMix ?? layout.population?.defaultOutfitMix);
    }
  }
  const defaultHordeType = claimed(view.actors, 'settlementHorde')?.id;
  for (const horde of layout.hordes ?? []) {
    const actorType = horde.type ?? defaultHordeType;
    if (actorType) {
      addActorToBounds(bounds, actorType, horde.members?.[1] ?? HORDE_MEMBERS[1], layout.population?.defaultOutfitMix);
    }
  }
};

const foldLayoutBuildings = (
  view: Registry,
  layout: SiteLayoutDef,
  bounds: WorldBounds,
  opts: SiteFoldInternalOptions,
): void => {
  const origin = `siteLayouts:${layout.id}`;
  const includeApproachSurfaces = layout.tracks.length > 0 ? ('all' as const) : undefined;
  for (let i = 0; i < layout.buildings.length; i += 1) {
    const b = layout.buildings[i]!;
    const part = foldBuildingId(view, b.template, {
      lootContext: b.lootContext,
      siteTier: b.lootContext ? undefined : layout.lootContext.tier,
      style: b.style,
      aftermathOdds: innerAftermathOdds(layout.aftermathOdds, b.aftermathOdds),
      storeys: b.storeys ?? 1,
      grid: b.grid ?? `layout:${layout.id}:b${i}`,
      wired: b.wired,
      fixedLoot: b.fixedLoot,
      includeAuthoredMarkers: layout.authoredMarkers !== false,
      includeApproachSurfaces,
      outfitMix: b.outfitMix ?? layout.population?.defaultOutfitMix,
      origin: `${origin}:building[${i}]`,
      withoutSources: opts.withoutSources,
      memo: opts.memo,
      cache: opts.cache,
    });
    mergeWorldBounds(bounds, part, 'add');
  }
};

const foldLayoutSite = (view: Registry, layout: SiteLayoutDef, opts: SiteFoldInternalOptions): SiteFoldResult => {
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  const origin = `siteLayouts:${layout.id}`;

  addNaturalPaletteBlocks(view, bounds, {
    origin: `${origin}:terrain`,
    includeTrees: layout.woodlands.length > 0 || coverRulesHaveTrees(view, layout.cover),
    includeWater: (layout.water?.length ?? 0) > 0,
    withoutSources: opts.withoutSources,
  });
  addCoverBlocks(view, bounds, layout, {
    origin: `${origin}:cover`,
    hasWater: (layout.water?.length ?? 0) > 0,
    withoutSources: opts.withoutSources,
  });
  addTreeStocks(view, bounds, {
    area: layout.bounds,
    shapes: plantedShapes(view, layout),
    withoutSources: opts.withoutSources,
  });
  for (const surf of [...layout.tracks.map((t) => t.surface), ...(layout.paving ?? []).map((p) => p.surface)]) {
    if (!isAblated(opts.withoutSources, 'block', surf)) {
      addGroundToBounds(bounds, surf, 'unbounded', `${origin}:surface`);
    }
  }

  if (layout.population?.defaultOutfitMix) {
    defaultOutfitMixes.add(layout.population.defaultOutfitMix);
  }
  for (const area of layout.population?.areas ?? []) {
    defaultOutfitMixes.add(area.outfitMix);
  }

  foldLayoutBuildings(view, layout, bounds, opts);
  foldLayoutShowroom(view, layout, bounds, opts);
  foldLayoutActorsAndVehicles(view, layout, bounds);
  return { bounds, defaultOutfitMixes };
};

const foldPoolChoices = (
  view: Registry,
  choices: readonly {
    readonly ref: {
      readonly kind: 'template' | 'assembly' | 'piece';
      readonly id: string;
      readonly style?: string | undefined;
    };
    readonly weight: number;
    readonly atLeast?: number | undefined;
    readonly atMost?: number | undefined;
  }[],
  draws: number,
  params: Omit<TemplateWalkParams, 'style' | 'storeys'> & { readonly maxStoreys?: number | undefined },
): WorldBounds => {
  const poolBounds: PoolChoiceBound[] = [];
  for (const choice of choices) {
    if (choice.weight <= 0 && (choice.atLeast ?? 0) <= 0) {
      continue;
    }
    const tplDef = choice.ref.kind === 'template' ? view.templates.get(choice.ref.id) : undefined;
    const storeys =
      tplDef && params.maxStoreys ? Math.min(params.maxStoreys, tplDef.maxStoreys ?? params.maxStoreys) : 1;
    const child = foldTemplateOrAssembly(view, choice.ref, {
      ...params,
      style: choice.ref.style,
      storeys,
    });
    poolBounds.push({
      weight: choice.weight,
      atLeast: choice.atLeast ?? 0,
      atMost: choice.atMost,
      bounds: child,
    });
  }
  return boundPoolDraws(poolBounds, draws);
};

const foldTemplateOrPoolRef = (
  view: Registry,
  bounds: WorldBounds,
  ref: {
    readonly template?: string | undefined;
    readonly pool?: string | undefined;
    readonly style?: string | undefined;
  },
  walkParams: TemplateWalkParams,
): void => {
  if (ref.template) {
    mergeWorldBounds(bounds, foldBuildingId(view, ref.template, { ...walkParams, style: ref.style }), 'add');
  } else if (ref.pool) {
    const pool = view.mapPools.get(ref.pool);
    if (pool) {
      mergeWorldBounds(bounds, foldPoolChoices(view, pool.choices, 1, walkParams), 'add');
    }
  }
};

const foldComposedFillAsk = (
  view: Registry,
  site: ComposedSiteDef,
  ask: Extract<ComposedSiteDef['asks'][number], { kind: 'fill' }>,
  ctx: {
    readonly bounds: WorldBounds;
    readonly origin: string;
    readonly baseWalk: (subOrigin: string, grid?: string) => TemplateWalkParams;
  },
): void => {
  const totalCells = fillCells(site.bounds, ask.cellMetres).length;
  let claimedByMix = 0;
  for (const row of ask.mix) {
    const draws = Math.min(totalCells, row.count);
    claimedByMix += draws;
    const pool = view.mapPools.get(row.pool);
    if (pool) {
      mergeWorldBounds(
        ctx.bounds,
        foldPoolChoices(view, pool.choices, draws, ctx.baseWalk(`${ctx.origin}:fill:${ask.id}:mix`)),
        'add',
      );
    }
    if (row.occupants) {
      addOccupantDrawActorBounds(ctx.bounds, row.occupants, draws);
    }
  }
  const restDraws = ask.rest.emptyShare >= 1 ? 0 : Math.max(0, totalCells - claimedByMix);
  const restPool = view.mapPools.get(ask.rest.pool);
  if (restPool && restDraws > 0) {
    mergeWorldBounds(
      ctx.bounds,
      foldPoolChoices(view, restPool.choices, restDraws, ctx.baseWalk(`${ctx.origin}:fill:${ask.id}:rest`)),
      'add',
    );
  }
  if (ask.rest.occupants && restDraws > 0) {
    addOccupantDrawActorBounds(ctx.bounds, ask.rest.occupants, restDraws);
  }
};

const foldComposedCompoundAsk = (
  view: Registry,
  site: ComposedSiteDef,
  ask: Extract<ComposedSiteDef['asks'][number], { kind: 'compound' }>,
  ctx: {
    readonly bounds: WorldBounds;
    readonly origin: string;
    readonly baseWalk: (subOrigin: string, grid?: string) => TemplateWalkParams;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  for (const child of ask.children) {
    foldTemplateOrPoolRef(
      view,
      ctx.bounds,
      child,
      ctx.baseWalk(`${ctx.origin}:compound:${ask.id}:${child.id}`, `composed:${site.id}:${ask.id}:${child.id}`),
    );
  }
  if (ask.paving && !isAblated(ctx.withoutSources, 'block', ask.paving.surface)) {
    addGroundToBounds(ctx.bounds, ask.paving.surface, 'unbounded', `${ctx.origin}:compound:${ask.id}:paving`);
  }
  if (ask.occupants) {
    addOccupantDrawActorBounds(ctx.bounds, ask.occupants, 1);
  }
};

const foldComposedAsk = (
  view: Registry,
  site: ComposedSiteDef,
  ask: ComposedSiteDef['asks'][number],
  ctx: {
    readonly bounds: WorldBounds;
    readonly origin: string;
    readonly baseWalk: (subOrigin: string, grid?: string) => TemplateWalkParams;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  if (ask.kind === 'place') {
    foldTemplateOrPoolRef(
      view,
      ctx.bounds,
      ask,
      ctx.baseWalk(`${ctx.origin}:ask:${ask.id}`, `composed:${site.id}:${ask.id}`),
    );
    for (const veh of ask.vehicles ?? []) {
      addVehicleToBounds(ctx.bounds, veh, 1);
    }
    return;
  }
  if (ask.kind === 'compound') {
    foldComposedCompoundAsk(view, site, ask, ctx);
    return;
  }
  if (ask.kind === 'fill') {
    foldComposedFillAsk(view, site, ask, ctx);
    return;
  }
  if (ask.kind === 'roads') {
    for (const road of ask.roads) {
      const surface = view.roadProfiles.get(road.profile)?.surface;
      if (surface && !isAblated(ctx.withoutSources, 'block', surface)) {
        addGroundToBounds(ctx.bounds, surface, 'unbounded', `${ctx.origin}:roads:${ask.id}`);
      }
    }
  }
};

const foldComposedSite = (view: Registry, site: ComposedSiteDef, opts: SiteFoldInternalOptions): SiteFoldResult => {
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  const origin = `scenarios:${site.id}`;

  addNaturalPaletteBlocks(view, bounds, {
    origin: `${origin}:terrain`,
    includeTrees: site.woodlands.length > 0 || coverRulesHaveTrees(view, site.cover),
    includeWater: (site.relief?.water.length ?? 0) > 0,
    withoutSources: opts.withoutSources,
  });
  addCoverBlocks(view, bounds, site, {
    origin: `${origin}:cover`,
    hasWater: (site.relief?.water.length ?? 0) > 0,
    withoutSources: opts.withoutSources,
  });
  addTreeStocks(view, bounds, {
    area: site.bounds,
    shapes: plantedShapes(view, site),
    withoutSources: opts.withoutSources,
  });

  const hasRoads = site.asks.some((a) => a.kind === 'roads' && a.roads.length > 0);
  const baseWalk = (subOrigin: string, grid?: string): TemplateWalkParams => ({
    siteTier: site.lootContext.tier,
    aftermathOdds: site.aftermathOdds,
    includeAuthoredMarkers: site.population.authoredMarkers,
    includeApproachSurfaces: hasRoads ? 'all' : undefined,
    grid,
    origin: subOrigin,
    withoutSources: opts.withoutSources,
    memo: opts.memo,
    cache: opts.cache,
  });

  for (const ask of site.asks) {
    foldComposedAsk(view, site, ask, { bounds, origin, baseWalk, withoutSources: opts.withoutSources });
  }
  for (const link of site.links) {
    const trans = foldBuildingId(view, link.transition.assembly, baseWalk(`${origin}:link:${link.id}`));
    mergeWorldBounds(bounds, scaleWorldBounds(trans, 2), 'add');
  }
  const ordinaryWeights = ordinarySpawnWeights(view);
  for (const roam of site.population.roaming) {
    for (const [actorType, weight] of ordinaryWeights) {
      if (weight > 0) {
        addActorToBounds(bounds, actorType, roam.members[1]);
      }
    }
  }
  addEventRuleActorBounds(bounds, site.eventRules);
  if (site.waves) {
    addWaveActorBounds(bounds, site.waves, site.hordeCountBudget ?? HORDE_MEMBERS[1]);
  }
  return { bounds, defaultOutfitMixes };
};

const cityCellsCount = (
  grid: Pick<CityGrid, 'blocksX' | 'blocksZ' | 'street' | 'blockX' | 'blockZ' | 'bounds'>,
): number => {
  let count = 0;
  for (let j = -grid.blocksZ; j < grid.blocksZ; j += 1) {
    for (let i = -grid.blocksX; i < grid.blocksX; i += 1) {
      const x0 = i * (grid.street + grid.blockX);
      const z0 = j * (grid.street + grid.blockZ);
      if (
        grid.bounds &&
        (x0 < grid.bounds.x0 ||
          z0 < grid.bounds.z0 ||
          x0 + grid.street + grid.blockX > grid.bounds.x1 ||
          z0 + grid.street + grid.blockZ > grid.bounds.z1)
      ) {
        continue;
      }
      count += 1;
    }
  }
  return count;
};

const minChoiceWidth = (
  view: Registry,
  choices: readonly { readonly ref: { readonly kind: string; readonly id: string } }[],
): number => {
  let minW = Number.POSITIVE_INFINITY;
  for (const { ref } of choices) {
    const def = ref.kind === 'template' ? view.templates.get(ref.id) : view.mapAssemblies.get(ref.id);
    if (!def) {
      continue;
    }
    const [along] = footprint({ template: def, turn: frontFacingTurn(def.access?.front) });
    minW = Math.min(minW, along);
  }
  return Number.isFinite(minW) && minW > 0 ? minW : 1;
};

const foldCityComposition = (
  view: Registry,
  comp: NonNullable<CityScenarioDef['composition']>,
  ctx: {
    readonly bounds: WorldBounds;
    readonly origin: string;
    readonly cells: number;
    readonly walk: (subOrigin: string, extra?: Partial<TemplateWalkParams>) => TemplateWalkParams;
  },
): void => {
  const { bounds, origin, cells, walk } = ctx;
  for (let i = 0; i < comp.leads.length; i += 1) {
    const lead = comp.leads[i]!;
    mergeWorldBounds(
      bounds,
      foldBuildingId(view, lead.template, walk(`${origin}:lead[${i}]`, { fixedLoot: lead.fixedLoot })),
      'add',
    );
  }
  for (let i = 0; i < (comp.events ?? []).length; i += 1) {
    const ev = comp.events![i]!;
    mergeWorldBounds(
      bounds,
      foldBuildingId(view, ev.template, walk(`${origin}:event[${i}]`, { fixedLoot: ev.fixedLoot })),
      'add',
    );
  }
  for (let i = 0; i < comp.landmarks.length; i += 1) {
    mergeWorldBounds(bounds, foldBuildingId(view, comp.landmarks[i]!, walk(`${origin}:landmark[${i}]`)), 'add');
  }
  if (comp.incidentalTemplates.length > 0 && cells > 0) {
    const incChoices = comp.incidentalTemplates.map((id) => ({
      ref: { kind: buildingKind(view, id) ?? ('template' as const), id },
      weight: 1,
    }));
    mergeWorldBounds(bounds, foldPoolChoices(view, incChoices, cells, walk(`${origin}:incidental`)), 'add');
  }
};

const foldCityLotsAndComposition = (
  view: Registry,
  scenario: CityScenarioDef,
  ctx: {
    readonly bounds: WorldBounds;
    readonly origin: string;
    readonly cells: number;
    readonly defaultMix: string | undefined;
    readonly walk: (subOrigin: string, extra?: Partial<TemplateWalkParams>) => TemplateWalkParams;
  },
): void => {
  const { bounds, origin, defaultMix, walk } = ctx;
  const stopsByLot = new Map<string, FixedLootOverrideDef[]>();
  for (const stop of scenario.composition?.stops ?? []) {
    const list = stopsByLot.get(stop.lot) ?? [];
    list.push(...stop.fixedLoot);
    stopsByLot.set(stop.lot, list);
  }
  for (const lot of scenario.city.lots ?? []) {
    const lotWalk = walk(`${origin}:lot:${lot.id}`, {
      grid: `city:${scenario.id}:lot:${lot.id}`,
      outfitMix: lot.outfitMix ?? defaultMix,
      fixedLoot: stopsByLot.get(lot.id),
    });
    if (lot.source?.kind === 'template' || lot.source?.kind === 'assembly') {
      mergeWorldBounds(
        bounds,
        foldTemplateOrAssembly(view, { kind: lot.source.kind, id: lot.source.id, style: lot.source.style }, lotWalk),
        'add',
      );
    } else if (lot.source?.kind === 'pool') {
      mergeWorldBounds(bounds, foldPoolChoices(view, lotChoices(view, scenario.city, lot), 1, lotWalk), 'add');
    }
  }
  if (scenario.composition) {
    foldCityComposition(view, scenario.composition, ctx);
  }
};

const foldCityFillsAndProps = (
  view: Registry,
  city: CityScenarioDef['city'],
  ctx: {
    readonly bounds: WorldBounds;
    readonly origin: string;
    readonly cells: number;
    readonly walk: (subOrigin: string, extra?: Partial<TemplateWalkParams>) => TemplateWalkParams;
  },
): number => {
  const { bounds, origin, cells, walk } = ctx;
  let maxRowBuildings = 0;
  if (city.fillRows !== false && cells > 0) {
    const rowAlong = city.blockX - 2 * city.pad;
    const admitted = admittedChoices(view, city.pool, city.settlementKind, {
      along: rowAlong,
      depth: cityRowDepth(city),
    });
    const minW = minChoiceWidth(view, admitted);
    maxRowBuildings = cells * city.rows * Math.max(0, Math.floor((rowAlong + city.gap) / (minW + city.gap)));
    if (maxRowBuildings > 0) {
      mergeWorldBounds(
        bounds,
        foldPoolChoices(view, admitted, maxRowBuildings, { ...walk(`${origin}:fill`), maxStoreys: 1 }),
        'add',
      );
    }
  }
  if (city.ring) {
    const alongX = city.blockX - 2 * city.pad;
    const alongZ = city.blockZ - 2 * city.pad;
    const admitted = admittedChoices(view, city.ring.pool, city.settlementKind, {
      along: Math.max(alongX, alongZ),
      depth: cityRowDepth(city),
    });
    const minW = minChoiceWidth(view, admitted);
    const perCellX = Math.max(0, Math.floor((alongX + city.gap) / (minW + city.gap)));
    const perCellZ = Math.max(0, Math.floor((alongZ + city.gap) / (minW + city.gap)));
    const ringSlots = 4 * city.blocksX * perCellX + 4 * city.blocksZ * perCellZ;
    if (ringSlots > 0) {
      mergeWorldBounds(
        bounds,
        foldPoolChoices(view, admitted, ringSlots, { ...walk(`${origin}:ring`), maxStoreys: 1 }),
        'add',
      );
    }
  }
  for (const propId of city.streetProps ?? []) {
    const choices = streetPropRows(view, propId).map((c) => ({ ...c, atLeast: 0 }));
    if (choices.length > 0 && cells > 0) {
      mergeWorldBounds(bounds, foldPoolChoices(view, choices, cells, walk(`${origin}:streetProp:${propId}`)), 'add');
    }
  }
  return maxRowBuildings;
};

const foldCityPerimeter = (
  view: Registry,
  city: CityScenarioDef['city'],
  ctx: {
    readonly bounds: WorldBounds;
    readonly origin: string;
    readonly walk: (subOrigin: string, extra?: Partial<TemplateWalkParams>) => TemplateWalkParams;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  if (!city.perimeter) {
    return;
  }
  const { block, wire, gate, lining } = city.perimeter;
  if (!isAblated(ctx.withoutSources, 'block', block)) {
    addBlockToBounds(ctx.bounds, block, 'unbounded', `${ctx.origin}:perimeter`);
  }
  if (wire && !isAblated(ctx.withoutSources, 'block', wire.block)) {
    addBlockToBounds(ctx.bounds, wire.block, 'unbounded', `${ctx.origin}:perimeter:wire`);
  }
  if (gate) {
    mergeWorldBounds(
      ctx.bounds,
      scaleWorldBounds(foldBuildingId(view, gate.assembly, ctx.walk(`${ctx.origin}:perimeter:gate`)), 2),
      'add',
    );
  }
  if (lining) {
    const spanX = 2 * city.blocksX * (city.street + city.blockX) + city.street;
    const spanZ = 2 * city.blocksZ * (city.street + city.blockZ) + city.street;
    const copies = 2 * Math.ceil(spanX / lining.pitch) + 2 * Math.ceil(spanZ / lining.pitch);
    mergeWorldBounds(
      ctx.bounds,
      scaleWorldBounds(foldBuildingId(view, lining.assembly, ctx.walk(`${ctx.origin}:perimeter:lining`)), copies),
      'add',
    );
  }
};

const foldCityPopulation = (
  view: Registry,
  scenario: CityScenarioDef,
  bounds: WorldBounds,
  opts: { readonly maxRowBuildings: number; readonly defaultMix: string | undefined },
): void => {
  addEventRuleActorBounds(bounds, scenario.eventRules, opts.defaultMix);
  if (!scenario.population.settlementPressure) {
    return;
  }
  const groups = Math.max(1, Math.ceil(opts.maxRowBuildings / scenario.population.groupSize));
  const stragglers = countSettlementStragglers(groups, scenario.population.extraStragglers);
  for (const [actorType, weight] of ordinarySpawnWeights(view)) {
    if (weight > 0) {
      addActorToBounds(bounds, actorType, stragglers, opts.defaultMix);
    }
  }
  const hordeActor = claimed(view.actors, 'settlementHorde')?.id;
  if (hordeActor && scenario.population.hordes > 0) {
    addActorToBounds(bounds, hordeActor, scenario.population.hordes * HORDE_MEMBERS[1], opts.defaultMix);
  }
};

const foldCityScenario = (view: Registry, scenario: CityScenarioDef, opts: SiteFoldInternalOptions): SiteFoldResult => {
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  const origin = `scenarios:${scenario.id}`;
  const cells = cityCellsCount(scenario.city);
  const defaultMix = scenario.population.outfit?.defaultOutfitMix;
  if (defaultMix) {
    defaultOutfitMixes.add(defaultMix);
  }
  for (const area of scenario.population.outfit?.areas ?? []) {
    defaultOutfitMixes.add(area.outfitMix);
  }

  addNaturalPaletteBlocks(view, bounds, {
    origin: `${origin}:terrain`,
    includeTrees: false,
    includeWater: false,
    pavedStreets: true,
    withoutSources: opts.withoutSources,
  });

  const walk = (subOrigin: string, extra?: Partial<TemplateWalkParams>): TemplateWalkParams => ({
    aftermathOdds: scenario.aftermathOdds,
    includeAuthoredMarkers: scenario.population.authoredMarkers,
    includeApproachSurfaces: 'trail',
    outfitMix: defaultMix,
    origin: subOrigin,
    withoutSources: opts.withoutSources,
    memo: opts.memo,
    cache: opts.cache,
    ...extra,
  });

  mergeWorldBounds(
    bounds,
    foldBuildingId(
      view,
      scenario.serviceTemplate,
      walk(`${origin}:service`, { grid: `city:${scenario.id}:service`, fixedLoot: scenario.composition?.fixedLoot }),
    ),
    'add',
  );
  foldCityLotsAndComposition(view, scenario, { bounds, origin, cells, defaultMix, walk });
  const maxRowBuildings = foldCityFillsAndProps(view, scenario.city, { bounds, origin, cells, walk });
  foldCityPerimeter(view, scenario.city, { bounds, origin, walk, withoutSources: opts.withoutSources });
  for (const ug of scenario.city.underground ?? []) {
    mergeWorldBounds(
      bounds,
      foldBuildingId(
        view,
        ug.assembly,
        walk(`${origin}:underground:${ug.id}`, { grid: `city:${scenario.id}:ug:${ug.id}` }),
      ),
      'add',
    );
  }
  foldCityPopulation(view, scenario, bounds, { maxRowBuildings, defaultMix });
  return { bounds, defaultOutfitMixes };
};

const foldGeneratedCity = (view: Registry, bounds: WorldBounds, opts: SiteFoldInternalOptions): void => {
  if (view.cityBenchmarks.size === 1) {
    const grid = benchmarkCityGrid(view);
    const cells = cityCellsCount(grid);
    const rowAlong = grid.blockX - 2 * grid.pad;
    const admitted =
      grid.pool && grid.settlementKind
        ? admittedChoices(view, grid.pool, grid.settlementKind, { along: rowAlong, depth: cityRowDepth(grid) })
        : [];
    const minW = minChoiceWidth(view, admitted);
    const maxSlots = cells * grid.rows * Math.max(0, Math.floor((rowAlong + grid.gap) / (minW + grid.gap)));
    if (maxSlots > 0) {
      mergeWorldBounds(
        bounds,
        foldPoolChoices(view, admitted, maxSlots, {
          includeAuthoredMarkers: true,
          includeApproachSurfaces: 'trail',
          origin: 'generated:city',
          withoutSources: opts.withoutSources,
          memo: opts.memo,
          cache: opts.cache,
          maxStoreys: 4,
        }),
        'add',
      );
    }
  }
  addNaturalPaletteBlocks(view, bounds, {
    origin: 'generated:city:terrain',
    includeTrees: false,
    includeWater: false,
    pavedStreets: true,
    withoutSources: opts.withoutSources,
  });
};

/** A start's own density stands the forest in place of the field; with no start known, the field is what grows it. */
const forestCanPlant = (
  field: Parameters<typeof densityFieldCanBePositive>[0],
  startDensities: SiteFoldOptions['startDensities'] = [],
): boolean =>
  (startDensities.length === 0 ? [null] : startDensities).some((density) =>
    typeof density === 'number' ? density > 0 : densityFieldCanBePositive(field),
  );

const foldGeneratedSite = (view: Registry, siteId: string, opts: SiteFoldInternalOptions): SiteFoldResult => {
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  if (siteId === 'city') {
    foldGeneratedCity(view, bounds, opts);
  } else if (siteId === 'forest') {
    addNaturalPaletteBlocks(view, bounds, {
      origin: 'generated:forest',
      includeTrees: true,
      includeWater: false,
      withoutSources: opts.withoutSources,
    });
    const vegetation = claimed(view.siteGeneration, 'authoredSite')?.vegetation;
    if (vegetation && forestCanPlant(vegetation.forestDensityField, opts.startDensities)) {
      const reach = vegetation.forestHalfExtentMetres;
      addTreeStocks(view, bounds, {
        area: { x0: -reach, x1: reach, z0: -reach, z1: reach },
        shapes: new Set(vegetation.forestTreeMix),
        withoutSources: opts.withoutSources,
      });
    }
    for (const [actorType, weight] of ordinarySpawnWeights(view)) {
      if (weight > 0) {
        addActorToBounds(bounds, actorType, 'unbounded');
      }
    }
  } else if (siteId === 'weatheringTest') {
    addNaturalPaletteBlocks(view, bounds, {
      origin: 'generated:weatheringTest',
      includeTrees: false,
      includeWater: false,
      withoutSources: opts.withoutSources,
    });
  }
  return { bounds, defaultOutfitMixes };
};

export const foldCityStartPlacementBounds = (
  registry: Registry,
  siteId: string,
  placement: NonNullable<StartDef['placement']>,
  opts: Pick<SiteFoldOptions, 'withoutSources' | 'memo'> = {},
): WorldBounds => {
  const compute = (view: Registry): WorldBounds => {
    const scenario = view.scenarios.get(siteId);
    if (scenario?.kind !== 'assembledCity') {
      return createWorldBounds();
    }
    return foldBuildingId(view, placement.template, {
      aftermathOdds: scenario.aftermathOdds,
      includeAuthoredMarkers: scenario.population.authoredMarkers,
      outfitMix: scenario.population.outfit?.defaultOutfitMix,
      origin: `scenarios:${scenario.id}:start`,
      grid: `city:${scenario.id}:start`,
      fixedLoot: placement.fixedLoot,
      withoutSources: opts.withoutSources,
      memo: opts.memo,
      cache: createSiteFoldCache(),
    });
  };
  if (opts.memo) {
    const key = `reachability:cityStart:${siteId}:${withoutKey(opts.withoutSources)}:${serializeKeyPart(placement)}`;
    return scaleWorldBounds(opts.memo.run(registry, key, compute), 1);
  }
  return compute(registry);
};

export const foldSiteBounds = (registry: Registry, siteId: string, opts: SiteFoldOptions = {}): SiteFoldResult => {
  const baseOpts: SiteFoldOptions = {
    withoutSources: opts.withoutSources,
    memo: opts.memo,
    startDensities: opts.startDensities,
  };
  const compute = (view: Registry): SiteFoldResult => {
    const internalOpts: SiteFoldInternalOptions = { ...baseOpts, cache: createSiteFoldCache() };
    const layout = view.layouts.get(siteId);
    if (layout) {
      return foldLayoutSite(view, layout, internalOpts);
    }
    const scenario = view.scenarios.get(siteId);
    if (scenario) {
      return scenario.kind === 'composedSite'
        ? foldComposedSite(view, scenario, internalOpts)
        : foldCityScenario(view, scenario, internalOpts);
    }
    return foldGeneratedSite(view, siteId, internalOpts);
  };
  const result: SiteFoldResult = opts.memo
    ? (() => {
        const densities = serializeKeyPart(opts.startDensities);
        const key = `reachability:site:${siteId}:${withoutKey(opts.withoutSources)}:${densities}`;
        const cached = opts.memo.run(registry, key, compute);
        return {
          bounds: scaleWorldBounds(cached.bounds, 1),
          defaultOutfitMixes: new Set(cached.defaultOutfitMixes),
        };
      })()
    : compute(registry);
  if (opts.includeStartPlacement) {
    mergeWorldBounds(
      result.bounds,
      foldCityStartPlacementBounds(registry, siteId, opts.includeStartPlacement, baseOpts),
      'add',
    );
  }
  return result;
};

interface CellBlockCoverage {
  readonly blocks: ReadonlySet<string>;
  readonly mayBeUnowned: boolean;
}

interface AssemblyCellLookupOpts {
  readonly registry: Registry;
  readonly style: string | undefined;
  readonly aftermathOdds: AftermathOdds | undefined;
  readonly ancestors: readonly string[];
  readonly memo?: RegistryReadMemo | undefined;
}

const cellInBox = (cell: Vec3, at: Vec3, size: Vec3): boolean =>
  cell[0] >= at[0] &&
  cell[0] < at[0] + size[0] &&
  cell[1] >= at[1] &&
  cell[1] < at[1] + size[1] &&
  cell[2] >= at[2] &&
  cell[2] < at[2] + size[2];

const recordSolidBlock = (registry: Registry, blockIdx: number, out: Set<string>): void => {
  const id = blockIdx > 0 ? registry.blocks[blockIdx]?.id : undefined;
  if (id) {
    out.add(id);
  }
};

const assemblyJoinBlockAtCell = (
  assembly: MapAssemblyDef,
  localCell: Vec3,
  opts: AssemblyCellLookupOpts,
): CellBlockCoverage | undefined => {
  for (const join of assembly.joins) {
    const piece = getCompiledMapPiece(opts.registry, join.seam.piece, opts.style, opts.memo);
    const blockIdx = piece
      ? placedBlockAt({ template: piece, origin: join.seam.at, turn: join.seam.turn }, localCell)
      : undefined;
    if (blockIdx !== undefined) {
      const blocksOut = new Set<string>();
      recordSolidBlock(opts.registry, blockIdx, blocksOut);
      return { blocks: blocksOut, mayBeUnowned: false };
    }
  }
  return undefined;
};

const slotChoiceCoverage = (
  slot: MapAssemblyDef['slots'][number],
  choice: ReturnType<typeof kitSlotChoices>[number],
  localCell: Vec3,
  opts: AssemblyCellLookupOpts & { readonly blocksOut: Set<string> },
): boolean => {
  const childStyle = choice.ref.style ?? opts.style;
  if (choice.ref.kind === 'piece') {
    const piece = getCompiledMapPiece(opts.registry, choice.ref.id, childStyle, opts.memo);
    const blockIdx = piece
      ? placedBlockAt({ template: piece, origin: slot.at, turn: slot.turn }, localCell)
      : undefined;
    if (blockIdx === undefined) {
      return false;
    }
    recordSolidBlock(opts.registry, blockIdx, opts.blocksOut);
    return true;
  }
  const childAsm = opts.registry.mapAssemblies.get(choice.ref.id);
  if (!childAsm) {
    return false;
  }
  const [cu, cv] = unturned(childAsm.size, slot.turn, localCell[0] - slot.at[0], localCell[2] - slot.at[2]);
  const childRes = assemblyBlocksAtLocalCell(childAsm, [cu, localCell[1] - slot.at[1], cv], {
    ...opts,
    style: childStyle,
  });
  for (const id of childRes.blocks) {
    opts.blocksOut.add(id);
  }
  return !childRes.mayBeUnowned;
};

const assemblyBlocksAtLocalCell = (
  assembly: MapAssemblyDef,
  localCell: Vec3,
  opts: AssemblyCellLookupOpts,
): CellBlockCoverage => {
  if (!cellInBox(localCell, [0, 0, 0], assembly.size) || opts.ancestors.includes(assembly.id)) {
    return { blocks: new Set(), mayBeUnowned: true };
  }
  const joinHit = assemblyJoinBlockAtCell(assembly, localCell, opts);
  if (joinHit) {
    return joinHit;
  }
  const blocksOut = new Set<string>();
  const childOpts = {
    registry: opts.registry,
    style: opts.style,
    aftermathOdds: innerAftermathOdds(opts.aftermathOdds, assembly.aftermathOdds),
    ancestors: [...opts.ancestors, assembly.id],
    memo: opts.memo,
    blocksOut,
  };
  let ownedByAll = false;
  for (const slot of assembly.slots) {
    if (!cellInBox(localCell, slot.at, slot.size)) {
      continue;
    }
    const choices = kitSlotChoices(opts.registry, slot).filter(
      (c) => aftermathWeight(opts.registry, c, childOpts.aftermathOdds) > 0,
    );
    if (choices.length > 0 && choices.every((choice) => slotChoiceCoverage(slot, choice, localCell, childOpts))) {
      ownedByAll = true;
    }
  }
  return { blocks: blocksOut, mayBeUnowned: !ownedByAll };
};

type StartCellLayer =
  | { readonly kind: 'template'; readonly placement: Placement }
  | {
      readonly kind: 'assembly';
      readonly assembly: MapAssemblyDef;
      readonly origin: Vec3;
      readonly turn: Turn;
      readonly style: string | undefined;
      readonly aftermathOdds: AftermathOdds | undefined;
    };

const collectStartCellLayers = (registry: Registry, layout: SiteLayoutDef): StartCellLayer[] => {
  const layers: StartCellLayer[] = [];
  for (let i = 0; i < layout.buildings.length; i += 1) {
    const building = layout.buildings[i]!;
    const source = buildingSource(registry, building);
    if (!source) {
      continue;
    }
    if (source.kind === 'template') {
      if (templateResolves(registry, source.definition)) {
        layers.push({
          kind: 'template',
          placement: placementOf(registry, building, layout.lootContext, layoutBuildingSite(0, layout, i)),
        });
      }
      continue;
    }
    const origin = blocks(building.position);
    origin[1] -= templateEnvelope(source.definition).groundLayer ?? 0;
    layers.push({
      kind: 'assembly',
      assembly: source.definition,
      origin,
      turn: ((building.rotation / 90) & 3) as Turn,
      style: building.style,
      aftermathOdds: innerAftermathOdds(layout.aftermathOdds, building.aftermathOdds),
    });
  }
  const sp = layout.showroom ? slotPlacement(registry, layout) : undefined;
  if (sp) {
    layers.push({ kind: 'template', placement: sp });
  }
  return layers;
};

const applyStartCellLayer = (
  registry: Registry,
  layer: StartCellLayer,
  cell: Vec3,
  opts: { readonly out: Set<string>; readonly memo?: RegistryReadMemo | undefined },
): boolean => {
  if (layer.kind === 'template') {
    const blockIdx = placedBlockAt(layer.placement, cell);
    if (blockIdx === undefined) {
      return true;
    }
    recordSolidBlock(registry, blockIdx, opts.out);
    return false;
  }
  const [u, v] = unturned(layer.assembly.size, layer.turn, cell[0] - layer.origin[0], cell[2] - layer.origin[2]);
  const cov = assemblyBlocksAtLocalCell(layer.assembly, [u, cell[1] - layer.origin[1], v], {
    registry,
    style: layer.style,
    aftermathOdds: layer.aftermathOdds,
    ancestors: [],
    memo: opts.memo,
  });
  for (const id of cov.blocks) {
    opts.out.add(id);
  }
  return cov.mayBeUnowned;
};

const pointNearPolyline = (
  xm: number,
  zm: number,
  points: readonly (readonly [number, number])[],
  maxDist: number,
): boolean => {
  const maxDist2 = maxDist * maxDist;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [ax, az] = points[i]!;
    const [bx, bz] = points[i + 1]!;
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((xm - ax) * dx + (zm - az) * dz) / len2)) : 0;
    const dist2 = (xm - (ax + t * dx)) ** 2 + (zm - (az + t * dz)) ** 2;
    if (dist2 <= maxDist2) {
      return true;
    }
  }
  return points.length === 1 && (xm - points[0]![0]) ** 2 + (zm - points[0]![1]) ** 2 <= maxDist2;
};

const addLayoutApproachSurfaces = (registry: Registry, layout: SiteLayoutDef, out: Set<string>): void => {
  for (const building of layout.buildings) {
    const source = buildingSource(registry, building);
    const surface = source?.definition.access?.approach?.surface;
    if (surface) {
      out.add(surface);
    }
  }
};

const addPaletteTerrainFallback = (registry: Registry, layout: SiteLayoutDef, out: Set<string>): void => {
  if (!claimed(registry.siteGeneration, 'authoredSite')) {
    return;
  }
  const palette = sitePalette(registry);
  const baseIds: number[] = [palette.terrain.grass, palette.terrain.dirt, palette.terrain.rock, palette.paving];
  if ((layout.water?.length ?? 0) > 0) {
    baseIds.push(palette.terrain.sand, palette.terrain.water);
  }
  if (layout.woodlands.length > 0 || coverRulesHaveTrees(registry, layout.cover)) {
    baseIds.push(palette.trees.trunk, palette.trees.branch, palette.trees.leaves, palette.leafLitter);
  }
  for (const idx of baseIds) {
    const id = registry.blocks[idx]?.id;
    if (id) {
      out.add(id);
    }
  }
};

/** The classes the cover can give a cell centre: none off the site, and relief wherever no region is sure to hold. */
const coverClassesAt = (registry: Registry, layout: SiteLayoutDef, x: number, z: number): readonly string[] => {
  const { x0, x1, z0, z1 } = layout.bounds;
  if (x < x0 || x >= x1 || z < z0 || z >= z1) {
    return [];
  }
  const profiles = claimed(registry.siteGeneration, 'authoredSite')?.vegetation.regionProfiles ?? {};
  const held = regionsThatMayHold(layout.woodlands, profiles, x, z);
  return held.certain ? held.classes : [...held.classes, ...reliefWinners(layout, (layout.water?.length ?? 0) > 0)];
};

const addTerrainFallbackAtCell = (registry: Registry, layout: SiteLayoutDef, cell: Vec3, out: Set<string>): void => {
  addPaletteTerrainFallback(registry, layout, out);
  const xm = (cell[0] + 0.5) * TEMPLATE_BLOCK_SIZE;
  const zm = (cell[2] + 0.5) * TEMPLATE_BLOCK_SIZE;
  for (const id of coverSurfaces(registry, coverClassesAt(registry, layout, xm, zm))) {
    out.add(id);
  }
  for (const pav of layout.paving ?? []) {
    if (xm >= pav.rect.x0 && xm <= pav.rect.x1 && zm >= pav.rect.z0 && zm <= pav.rect.z1) {
      out.add(pav.surface);
    }
  }
  for (const track of layout.tracks) {
    if (pointNearPolyline(xm, zm, track.points, track.width / 2 + TEMPLATE_BLOCK_SIZE / 2)) {
      out.add(track.surface);
    }
  }
  if (layout.showroom?.catalogue?.floor) {
    out.add(layout.showroom.catalogue.floor);
  }
  addLayoutApproachSurfaces(registry, layout, out);
};

export const attainableBlockIds = (bounds: WorldBounds): string[] => {
  const out: string[] = [];
  for (const [id, cnt] of bounds.blocks) {
    if (!isZeroCount(cnt)) {
      out.push(id);
    }
  }
  return out;
};

/**
 * Resolves all attainable authored block ids at a world cell for a start's `fires` or `blockDamage` entries,
 * using the runtime half-metre placement authority (`packages/engine/src/core/authoredPlacement.ts`, `placementOf`)
 * and conservative variant coverage for assemblies on literal layouts. For non-layout scenario sites where world
 * coordinates depend on composition or generation, conservatively returns `fallbackBlocks` when supplied.
 * Returns `undefined` when the start authors neither, avoiding any compilation overhead on normal starts.
 */
export const resolveStartBlockAtCell = (
  registry: Registry,
  start: StartDef,
  memo?: RegistryReadMemo,
  fallbackBlocks?: readonly string[],
): ((cell: Vec3) => readonly string[]) | undefined => {
  if ((start.fires?.length ?? 0) === 0 && (start.blockDamage?.length ?? 0) === 0) {
    return undefined;
  }
  const layout = registry.layouts.get(start.site);
  if (!layout) {
    return fallbackBlocks && fallbackBlocks.length > 0 ? () => fallbackBlocks : undefined;
  }
  const layers = collectStartCellLayers(registry, layout);
  return (cell: Vec3): readonly string[] => {
    const out = new Set<string>();
    let mayFallThrough = true;
    for (let i = layers.length - 1; i >= 0 && mayFallThrough; i -= 1) {
      mayFallThrough = applyStartCellLayer(registry, layers[i]!, cell, { out, memo });
    }
    if (mayFallThrough) {
      addTerrainFallbackAtCell(registry, layout, cell, out);
    }
    return [...out];
  };
};

export const foldSitesAndStartBounds = (params: {
  readonly registry: Registry;
  readonly siteIds: readonly string[];
  readonly start?: StartDef | undefined;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly memo?: RegistryReadMemo | undefined;
  readonly blockAtCell?: ((cell: Vec3) => readonly string[]) | undefined;
}): SiteFoldResult => {
  const { registry, siteIds, start, withoutSources, memo, blockAtCell } = params;
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  let startSiteBlocks: readonly string[] | undefined;
  for (const siteId of siteIds) {
    const res = foldSiteBounds(registry, siteId, {
      withoutSources,
      memo,
      includeStartPlacement: start?.site === siteId ? start.placement : undefined,
      startDensities: start?.site === siteId ? [start.density] : undefined,
    });
    mergeWorldBounds(bounds, res.bounds, 'add');
    if (start?.site === siteId) {
      startSiteBlocks = attainableBlockIds(res.bounds);
    }
    for (const mix of res.defaultOutfitMixes) {
      defaultOutfitMixes.add(mix);
    }
  }
  if (start) {
    addStartKitBounds(
      { registry, withoutSources },
      bounds,
      start,
      blockAtCell ?? resolveStartBlockAtCell(registry, start, memo, startSiteBlocks ?? attainableBlockIds(bounds)),
    );
  }
  return { bounds, defaultOutfitMixes };
};

interface FiniteStockSink {
  readonly finiteStocks: Map<string, Stock>;
  readonly finiteStockBounds: Map<string, Rational>;
  overflowError?: { readonly goalId: string; readonly reason: string } | undefined;
}

const recordStockOverflow = (sink: FiniteStockSink, stock: Stock): void => {
  if (!sink.overflowError) {
    sink.overflowError = { goalId: stockKey(stock), reason: 'magnitude-limit' };
  }
};

const addFiniteStock = (sink: FiniteStockSink, stock: Stock, count: CountBound): void => {
  const key = stockKey(stock);
  const rat = countToRational(count);
  if (rat === 'overflow') {
    recordStockOverflow(sink, stock);
    return;
  }
  if (rat === 'unbounded') {
    sink.finiteStocks.delete(key);
    sink.finiteStockBounds.delete(key);
  } else {
    sink.finiteStocks.set(key, stock);
    const prev = sink.finiteStockBounds.get(key);
    const nextNum = prev ? prev.num + rat.num : rat.num;
    if (bitLength(nextNum) > MAX_COUNT_BITS) {
      recordStockOverflow(sink, stock);
      return;
    }
    sink.finiteStockBounds.set(key, { num: nextNum, den: 1n });
  }
};

const addBlockRepairOpp = (
  registry: Registry,
  bounds: WorldBounds,
  recipe: NonNullable<ReturnType<Registry['recipes']['get']>>,
  sink: FiniteStockSink,
): void => {
  const { repair } = recipe;
  if (!repair?.block) {
    return;
  }
  const stock = repairOpportunityStock(`block:${repair.block}`, recipe.id);
  addFiniteStock(sink, stock, 0);
  const dmg = bounds.blockDamagePoints.get(repair.block);
  const blockIdx = registry.blockIds.get(repair.block);
  const blockDef = blockIdx === undefined ? undefined : registry.blocks[blockIdx];
  const durability = blockDef ? registry.blockMaterials.get(blockDef.material)?.durability : undefined;
  if (dmg === undefined || dmg <= 0 || durability === undefined) {
    return;
  }
  const ceiling = safeRepairCeiling(registry, recipe);
  const opps = repairOpportunitiesForGap(entityOrBlockRepairGap(dmg, ceiling, durability), repair.amount, durability);
  addFiniteStock(sink, stock, mulCount(bounds.blocks.get(repair.block) ?? 1, opps));
};

const addRepairOppForRecipe = (
  registry: Registry,
  bounds: WorldBounds,
  recipe: NonNullable<ReturnType<Registry['recipes']['get']>>,
  sink: FiniteStockSink,
): void => {
  const { repair } = recipe;
  if (!repair) {
    return;
  }
  const ceiling = safeRepairCeiling(registry, recipe);
  if (repair.entity) {
    const stock = repairOpportunityStock(`entity:${repair.entity}`, recipe.id);
    addFiniteStock(sink, stock, 0);
    const placed = bounds.placed.get(repair.entity);
    const durability = registry.furniture.get(repair.entity)?.breach.durability;
    if (!placed || isZeroCount(placed.count) || placed.maxWear <= 0 || durability === undefined) {
      return;
    }
    const damage = Math.min(durability - 1, Math.ceil(placed.maxWear * durability));
    const opps = repairOpportunitiesForGap(
      entityOrBlockRepairGap(damage, ceiling, durability),
      repair.amount,
      durability,
    );
    addFiniteStock(sink, stock, mulCount(placed.count, opps));
    return;
  }
  if (repair.block) {
    addBlockRepairOpp(registry, bounds, recipe, sink);
    return;
  }
  if ('item' in recipe.result) {
    const itemId = recipe.result.item;
    const stock = repairOpportunityStock(itemId, recipe.id);
    addFiniteStock(sink, stock, 0);
    const entry = bounds.items.get(itemId);
    if (!entry || isZeroCount(entry.count) || entry.minCondition >= ceiling) {
      return;
    }
    const opps = repairOpportunitiesForGap(
      itemRepairGap(entry.minCondition, ceiling),
      Math.min(1, repair.amount),
      ceiling,
    );
    addFiniteStock(sink, stock, mulCount(entry.count, opps));
  }
};

const addInitialRepairOpportunities = (registry: Registry, bounds: WorldBounds, sink: FiniteStockSink): void => {
  for (const recipe of registry.recipes.values()) {
    addRepairOppForRecipe(registry, bounds, recipe, sink);
  }
};

export interface BuildWorldClosureParams {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly defaultOutfitMixes?: ReadonlySet<string> | undefined;
  readonly recipeIds?: ReadonlySet<string> | undefined;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly allowBooks?: boolean | undefined;
  readonly startingSkills?: Readonly<Record<string, number>> | undefined;
  readonly startingKnownRecipes?: ReadonlySet<string> | undefined;
  readonly startAttributes?: Readonly<Record<string, number>> | undefined;
  readonly retainedPolicy?: ClosureInput['retainedPolicy'];
  readonly limits?: ClosureInput['limits'];
  readonly memo?: RegistryReadMemo | undefined;
  readonly destructibleMode?: 'all' | 'nonEssentialRemovable' | undefined;
  readonly expandedBounds?: ((bounds: WorldBounds) => void) | undefined;
  readonly vehicleDescriptors?: ((descriptors: readonly VehicleRuntimeDescriptor[]) => void) | undefined;
}

const augmentHousingCraftMints = (
  registry: Registry,
  ops: ReturnType<typeof buildOperations>,
): ReturnType<typeof buildOperations> =>
  ops.map((op) => {
    const extraMints = op.mints.flatMap((m) => {
      if (m.stock.dim !== 'placed' || m.amount.num <= 0n) {
        return [];
      }
      const furnId = m.stock.type;
      const bpId = registry.furniture.get(furnId)?.takeApart?.parts;
      const bp = bpId ? registry.partBlueprints.get(bpId) : undefined;
      if (!bp) {
        return [];
      }
      const among = bp.failure?.among ?? [];
      return bp.slots.flatMap((slot) => [
        { stock: housingPartStock(furnId, slot.id), amount: m.amount },
        ...(slotHasInitialStock(slot, among)
          ? [{ stock: housingPartStock(furnId, `${slot.id}:initial`), amount: m.amount }]
          : []),
      ]);
    });
    return extraMints.length > 0 ? { ...op, mints: [...op.mints, ...extraMints] } : op;
  });

const recordMinVesselFill = (target: Map<string, Rational>, itemId: string, liquid: string, minVol: number): void => {
  const key = `${itemId}:${liquid}`;
  const rat: Rational = { num: BigInt(Math.round(minVol)), den: 1n };
  const prev = target.get(key);
  if (!prev || rat.num * prev.den < prev.num * rat.den) {
    target.set(key, rat);
  }
};

const seedOneItemStock = (
  item: NonNullable<ReturnType<Registry['items']['get']>>,
  entry: WorldBounds['items'] extends Map<string, infer V> ? V | undefined : never,
  thresholds: readonly Threshold[],
  acc: {
    readonly sink: FiniteStockSink;
    readonly minVesselFill: Map<string, Rational>;
    readonly vesselsWithFilledSource: Set<string>;
    readonly initialPresentItems: Set<string>;
    readonly initialUsableItems: Set<string>;
    readonly initialItemMaxCondition: Map<string, number>;
    readonly initialItemCharge: Map<string, number>;
    readonly initialItemRawCharge: Map<string, number>;
  },
): void => {
  if (!entry || isZeroCount(entry.count)) {
    for (const th of thresholds) {
      addFiniteStock(acc.sink, itemStock(item.id, th), 0);
    }
    if (item.vessel) {
      addFiniteStock(acc.sink, emptyVesselStock(item.id), 0);
    }
    return;
  }
  acc.initialPresentItems.add(item.id);
  acc.initialItemMaxCondition.set(item.id, entry.maxCondition);
  if (!isZeroCount(entry.usableCount)) {
    acc.initialUsableItems.add(item.id);
  }
  if (entry.maxCharge !== undefined) {
    acc.initialItemCharge.set(item.id, entry.maxCharge);
  }
  if (entry.maxRawCharge !== undefined) {
    acc.initialItemRawCharge.set(item.id, entry.maxRawCharge);
  }
  for (const th of thresholds) {
    addFiniteStock(acc.sink, itemStock(item.id, th), countMeetingThreshold(entry, th));
  }
  if (!item.vessel) {
    return;
  }
  addFiniteStock(acc.sink, emptyVesselStock(item.id), entry.emptyCount);
  if (!isZeroCount(entry.filledCount)) {
    acc.vesselsWithFilledSource.add(item.id);
  }
  for (const [liq, minVol] of entry.minFillByLiquid) {
    recordMinVesselFill(acc.minVesselFill, item.id, liq, minVol);
  }
};

const seedItemStocksAndFacts = (
  registry: Registry,
  workingBounds: WorldBounds,
  retainedPolicy: ClosureInput['retainedPolicy'],
  initial: {
    readonly sink: FiniteStockSink;
    readonly minVesselFill: Map<string, Rational>;
    readonly vesselsWithFilledSource: Set<string>;
  },
): {
  readonly initialPresentItems: Set<string>;
  readonly initialUsableItems: Set<string>;
  readonly initialItemMaxCondition: Map<string, number>;
  readonly initialItemCharge: Map<string, number>;
  readonly initialItemRawCharge: Map<string, number>;
} => {
  const retainedIds = new Set((retainedPolicy ?? []).flatMap((d) => (d.stock.dim === 'item' ? [d.stock.type] : [])));
  const itemThresholds = collectItemThresholds(registry, retainedIds);
  const acc = {
    ...initial,
    initialPresentItems: new Set<string>(),
    initialUsableItems: new Set<string>(),
    initialItemMaxCondition: new Map<string, number>(),
    initialItemCharge: new Map<string, number>(),
    initialItemRawCharge: new Map<string, number>(),
  };
  for (const item of registry.items.values()) {
    seedOneItemStock(item, workingBounds.items.get(item.id), itemThresholds.get(item.id) ?? [ZERO_INCLUSIVE], acc);
  }
  return {
    initialPresentItems: acc.initialPresentItems,
    initialUsableItems: acc.initialUsableItems,
    initialItemMaxCondition: acc.initialItemMaxCondition,
    initialItemCharge: acc.initialItemCharge,
    initialItemRawCharge: acc.initialItemRawCharge,
  };
};

const seedBlockAndBoardingStocks = (
  registry: Registry,
  workingBounds: WorldBounds,
  boardingsFound: ReadonlyMap<string, CountBound>,
  acc: {
    readonly initialPlacedTypes: Set<string>;
    readonly sink: FiniteStockSink;
  },
): void => {
  for (const bType of registry.boardings.keys()) {
    const cnt = boardingsFound.get(bType) ?? 0;
    if (!isZeroCount(cnt)) {
      acc.initialPlacedTypes.add(`boarding:${bType}`);
    }
    addFiniteStock(acc.sink, placedStock(`boarding:${bType}`), cnt);
  }
  for (const block of registry.blocks) {
    if (!block || block.id === 'air') {
      continue;
    }
    const cnt = workingBounds.blocks.get(block.id) ?? 0;
    if (!isZeroCount(cnt)) {
      acc.initialPlacedTypes.add(`block:${block.id}`);
    }
    addFiniteStock(acc.sink, placedStock(`block:${block.id}`), cnt);
  }
};

/** Every kind is seeded, none as zero: a stock the closure is not told of has no bound. */
const seedHarvestStocks = (registry: Registry, { trees, ground }: WorldBounds, sink: FiniteStockSink): void => {
  for (const kind of [treeKind(), ...TREE_SHAPES.map((shape) => treeKind(shape))]) {
    addFiniteStock(sink, { dim: 'harvest', kind }, trees.get(kind) ?? 0);
  }
  for (const { id, dig } of registry.blocks) {
    if (dig) {
      addFiniteStock(sink, { dim: 'harvest', kind: groundKind(id) }, ground.get(id) ?? 0);
    }
  }
};

const seedPlacedAndWorldStocks = (params: {
  readonly registry: Registry;
  readonly workingBounds: WorldBounds;
  readonly sink: FiniteStockSink;
  readonly destructibleMode?: 'all' | 'nonEssentialRemovable' | undefined;
}): Set<string> => {
  const { registry, workingBounds, sink, destructibleMode = 'all' } = params;
  for (const liquidId of registry.liquids.keys()) {
    addFiniteStock(sink, liquidStock(liquidId), workingBounds.liquids.get(liquidId) ?? 0);
  }
  seedHarvestStocks(registry, workingBounds, sink);
  const initialPlacedTypes = new Set<string>();
  const boardingsFound = new Map<string, CountBound>();
  for (const furn of registry.furniture.values()) {
    const entry = workingBounds.placed.get(furn.id);
    const cnt = entry?.count ?? 0;
    if (!isZeroCount(cnt)) {
      initialPlacedTypes.add(furn.id);
    }
    const takeApartCnt =
      destructibleMode === 'nonEssentialRemovable' && entry
        ? minCount(entry.removableCount, entry.nonEssentialCount)
        : cnt;
    addFiniteStock(sink, placedStock(furn.id), takeApartCnt);
    for (const [bType, bCnt] of entry?.boardings ?? []) {
      boardingsFound.set(bType, addCount(boardingsFound.get(bType) ?? 0, bCnt));
    }
  }
  seedBlockAndBoardingStocks(registry, workingBounds, boardingsFound, {
    initialPlacedTypes,
    sink,
  });
  return initialPlacedTypes;
};

/**
 * Wires extracted `WorldBounds` through vehicle extraction, housing part extraction, actor expansion,
 * operation compilation, and the runtime `PowerNetwork` hook to construct a complete `ClosureInput`.
 */
export const buildWorldClosureInput = (params: BuildWorldClosureParams): ClosureInput => {
  const { registry, bounds, withoutSources, memo } = params;
  const workingBounds = scaleWorldBounds(bounds, 1);

  const actorCombat = expandActorSourcesAndCombatFacts(registry, workingBounds, {
    withoutSources,
    defaultOutfitMixes: params.defaultOutfitMixes,
    memo,
  });
  const destructibleMode = params.destructibleMode ?? 'all';
  const fittedIndex = createFittedItemIndex(registry);
  const vehicleOut = extractVehicleSources(registry, workingBounds, withoutSources, fittedIndex);
  const housingOut = extractHousingPartOps({
    registry,
    bounds: workingBounds,
    withoutSources,
    destructibleMode,
    fittedIndex,
  });
  const generatorsByLiquid = getGeneratorsByLiquid(registry, memo);

  const placedFurnitureIds = new Set<string>();
  for (const [id, entry] of workingBounds.placed) {
    if (!isZeroCount(entry.count)) {
      placedFurnitureIds.add(id);
    }
  }
  const hasStrikablePiece = placedFurnitureIds.size > 0;
  const hasSolidTerrain = [...workingBounds.blocks.entries()].some(([id, cnt]) => {
    const idx = registry.blockIds.get(id);
    const block = idx === undefined ? undefined : registry.blocks[idx];
    return !isZeroCount(cnt) && Boolean(block?.solid);
  });
  const hasBashableTerrain = [...workingBounds.blocks.entries()].some(([id, cnt]) => {
    const idx = registry.blockIds.get(id);
    const block = idx === undefined ? undefined : registry.blocks[idx];
    return !isZeroCount(cnt) && Boolean(block?.solid && registry.blockMaterials.get(block.material)?.breakable);
  });

  const operations = augmentHousingCraftMints(
    registry,
    buildOperations({
      registry,
      recipeIds: params.recipeIds,
      withoutSources,
      allowBooks: params.allowBooks,
      extraOperations: [...vehicleOut.operations, ...housingOut.operations],
      hasActorTarget: actorCombat.hasActorTarget,
      hasHostileGuardableStrike: actorCombat.hasHostileGuardableStrike,
      maxGuardableDamage: actorCombat.maxGuardableDamage,
      hasStrikablePiece,
      hasSolidTerrain,
      hasBashableTerrain,
      actorBashBlows: actorCombat.actorBashBlows,
      startAttributes: params.startAttributes,
      placedFurnitureIds,
      fittedIndex,
      generatorsByLiquid,
      fittedTanks: vehicleOut.fittedTanks,
      startFireStrengthByBlock: workingBounds.startFireStrengthByBlock,
      embeddedLiquidsByItem: workingBounds.embeddedLiquids,
    }),
  );

  const sink: FiniteStockSink = {
    finiteStocks: new Map<string, Stock>(),
    finiteStockBounds: new Map<string, Rational>(),
  };
  const boundsOverflow = findCountOverflow(workingBounds);
  if (boundsOverflow) {
    sink.overflowError = { goalId: boundsOverflow, reason: 'magnitude-limit' };
  }
  const initialMinVesselFill = new Map<string, Rational>(vehicleOut.minVesselFill);
  const initialVesselsWithFilledSource = new Set<string>(vehicleOut.vesselsNeedingEmptyRow);

  const itemSeed = seedItemStocksAndFacts(registry, workingBounds, params.retainedPolicy, {
    sink,
    minVesselFill: initialMinVesselFill,
    vesselsWithFilledSource: initialVesselsWithFilledSource,
  });
  const initialPlacedTypes = seedPlacedAndWorldStocks({
    registry,
    workingBounds,
    sink,
    destructibleMode,
  });
  for (const { stock, count } of [...vehicleOut.vehiclePartStocks.values(), ...housingOut.housingPartStocks.values()]) {
    addFiniteStock(sink, stock, count);
  }
  addInitialRepairOpportunities(registry, workingBounds, sink);
  params.expandedBounds?.(workingBounds);
  params.vehicleDescriptors?.(vehicleOut.vehicleDescriptors);

  const initialItemFilledLiquids = new Map<string, Set<string>>();
  for (const [itemId, entry] of workingBounds.items) {
    if (entry.filledLiquids.size > 0) {
      initialItemFilledLiquids.set(itemId, new Set(entry.filledLiquids));
    }
  }

  return {
    registry,
    operations,
    finiteStockBounds: sink.finiteStockBounds,
    finiteStocks: sink.finiteStocks,
    initialPresentItems: itemSeed.initialPresentItems,
    initialUsableItems: itemSeed.initialUsableItems,
    initialItemMaxCondition: itemSeed.initialItemMaxCondition,
    initialPlacedTypes,
    initialMinVesselFill,
    initialVesselsWithFilledSource,
    initialDrawableLiquids: workingBounds.drawableLiquids,
    initialItemFilledLiquids,
    initialLitLights: workingBounds.litLights,
    initialItemCharge: itemSeed.initialItemCharge,
    initialItemRawCharge: itemSeed.initialItemRawCharge,
    startingSkills: params.startingSkills,
    startingKnownRecipes: params.startingKnownRecipes,
    startAttributes: params.startAttributes,
    hostileDamageKinds: actorCombat.hostileDamageKinds,
    hasMeleeTarget: actorCombat.hasActorTarget || hasStrikablePiece || hasSolidTerrain,
    hasStrikablePiece,
    hasSolidTerrain,
    hasBashableTerrain,
    retainedPolicy: params.retainedPolicy,
    powerHook: createPowerHook({
      registry,
      bounds: workingBounds,
      vehicles: vehicleOut.vehicleDescriptors,
      destructibleMode,
    }),
    limits: params.limits,
    initialInternalError: sink.overflowError,
  };
};
