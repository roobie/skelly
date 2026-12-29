// Unified upper-bound world walk (templates, assemblies, layouts, composed sites, cities, generated sites)
// and ClosureInput assembly.

import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from '../aftermathOdds.ts';
import { claimed } from '../capabilities.ts';
import { lotChoices } from '../cityLots.ts';
import { benchmarkCityGrid, type CityGrid } from '../cityPlan.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import { fillCells } from '../composeFill.ts';
import type { Registry } from '../content.ts';
import type { Vec3 } from '../coords.ts';
import type { Rational } from '../exactLinear.ts';
import { liftableFurniture } from '../furnitureMove.ts';
import { type LootContext, type LootDepth, lootDepthOf, withLootDepth } from '../loot.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
import type { ComposedSiteDef } from '../schema/scenarios.ts';
import type { StartDef } from '../schema/starts.ts';
import type { CityScenarioDef, FixedLootOverrideDef, SiteLayoutDef } from '../schema.ts';
import { admittedChoices, cityRowDepth, frontFacingTurn } from '../settlementPools.ts';
import { HORDE_MEMBERS, ordinarySpawnWeights } from '../settlementSpawns.ts';
import { slotPlacement } from '../showroom.ts';
import { sitePalette } from '../sitePalette.ts';
import {
  type CompiledTemplate,
  compileAssembly,
  compileTemplate,
  footprint,
  kitSlotChoices,
  placedBlockAt,
  stackTemplate,
  type Turn,
  templateResolves,
} from '../templates.ts';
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
  addBlockToBounds,
  addCount,
  addPlacedToBounds,
  addVehicleToBounds,
  boundPoolDraws,
  type CountBound,
  countMeetingThreshold,
  countToRational,
  createWorldBounds,
  isAblated,
  mergeWorldBounds,
  minCount,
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
  housingPartStock,
  itemStock,
  liquidStock,
  placedStock,
  repairOpportunityStock,
  type Stock,
  stockKey,
  type Threshold,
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
import { createPowerHook, extractHousingPartOps } from './power.ts';
import {
  getCompiledMapPiece,
  getCompiledTemplate,
  getGeneratorLiquids,
  isEssentialShelterPiece,
} from './staticIndex.ts';
import { extractVehicleSources } from './vehicleSources.ts';

export interface SiteFoldOptions {
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly memo?: RegistryReadMemo | undefined;
  readonly includeStartPlacement?: StartDef['placement'] | undefined;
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
  for (const [id, dev] of bounds.power.authoredDevices) {
    if (dev.grid === GRID_TOKEN) {
      const nextId = id.startsWith(GRID_TOKEN) ? `${targetGrid}${id.slice(GRID_TOKEN.length)}` : id;
      authoredDevices.set(nextId, { ...dev, id: nextId, grid: targetGrid });
    } else {
      authoredDevices.set(id, dev);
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

const addNaturalPaletteBlocks = (
  view: Registry,
  bounds: WorldBounds,
  opts: {
    readonly origin: string;
    readonly includeTrees: boolean;
    readonly includeWater: boolean;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  if (!claimed(view.siteGeneration, 'authoredSite')) {
    return;
  }
  const palette = sitePalette(view);
  const blockIds: number[] = [
    palette.terrain.grass,
    palette.terrain.dirt,
    palette.terrain.rock,
    palette.terrain.sand,
    palette.paving,
  ];
  if (opts.includeWater) {
    blockIds.push(palette.terrain.water);
  }
  if (opts.includeTrees) {
    blockIds.push(palette.trees.trunk, palette.trees.branch, palette.trees.leaves, palette.leafLitter);
  }
  for (const idx of blockIds) {
    const def = view.blocks[idx];
    if (def && !isAblated(opts.withoutSources, 'block', def.id)) {
      addBlockToBounds(bounds, def.id, 'unbounded', opts.origin);
    }
  }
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

const foldSingleTemplatePiece = (params: {
  readonly view: Registry;
  readonly piece: CompiledTemplate['pieces'][number];
  readonly pieceIndex: number;
  readonly effectiveGrid: string;
  readonly bounds: WorldBounds;
  readonly walkParams: TemplateWalkParams;
  readonly override: FixedLootOverrideDef | undefined;
  readonly buildingLootContext: LootContext;
}): void => {
  const { view, piece, pieceIndex, effectiveGrid, bounds, walkParams, override, buildingLootContext } = params;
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
      const devId = `${effectiveGrid}:${piece.furniture}:${posKey(piece.pos)}:${pieceIndex}`;
      bounds.power.authoredDevices.set(devId, {
        id: devId,
        furniture: piece.furniture,
        grid: effectiveGrid,
        unwired: walkParams.wired === false,
        stored: piece.stored,
        wear: piece.wear ?? 0,
        fixed: piece.fixed === true,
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
  for (let i = 0; i < compiled.pieces.length; i += 1) {
    const piece = compiled.pieces[i]!;
    foldSingleTemplatePiece({
      view,
      piece,
      pieceIndex: i,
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
  return `${ref.kind}:${ref.id}:${style}:${params.storeys ?? 1}:${hasGrid}:${wired}:${markers}:${params.outfitMix ?? ''}:${serializeKeyPart(params.lootContext)}:${params.siteTier ?? ''}:${serializeKeyPart(params.inheritedDepth)}:${serializeKeyPart(params.aftermathOdds)}`;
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
    addBlockToBounds(bounds, layout.showroom.catalogue.floor, 'unbounded', `${origin}:catalogue`);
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
  for (const surf of [...layout.tracks.map((t) => t.surface), ...(layout.paving ?? []).map((p) => p.surface)]) {
    if (!isAblated(opts.withoutSources, 'block', surf)) {
      addBlockToBounds(bounds, surf, 'unbounded', `${origin}:surface`);
    }
  }

  if (layout.population?.defaultOutfitMix) {
    defaultOutfitMixes.add(layout.population.defaultOutfitMix);
  }
  for (const area of layout.population?.areas ?? []) {
    defaultOutfitMixes.add(area.outfitMix);
  }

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
      outfitMix: b.outfitMix ?? layout.population?.defaultOutfitMix,
      origin: `${origin}:building[${i}]`,
      withoutSources: opts.withoutSources,
      memo: opts.memo,
      cache: opts.cache,
    });
    mergeWorldBounds(bounds, part, 'add');
  }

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
    addBlockToBounds(ctx.bounds, ask.paving.surface, 'unbounded', `${ctx.origin}:compound:${ask.id}:paving`);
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
        addBlockToBounds(ctx.bounds, surface, 'unbounded', `${ctx.origin}:roads:${ask.id}`);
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

  const baseWalk = (subOrigin: string, grid?: string): TemplateWalkParams => ({
    siteTier: site.lootContext.tier,
    aftermathOdds: site.aftermathOdds,
    includeAuthoredMarkers: site.population.authoredMarkers,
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

const streetPropChoices = (view: Registry, propId: string) => {
  const pool = view.mapPools.get(propId);
  if (pool) {
    return pool.choices;
  }
  if (view.templates.has(propId)) {
    return [{ ref: { kind: 'template' as const, id: propId }, weight: 1 }];
  }
  return [];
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
    const choices = streetPropChoices(view, propId);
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
    withoutSources: opts.withoutSources,
  });

  const walk = (subOrigin: string, extra?: Partial<TemplateWalkParams>): TemplateWalkParams => ({
    aftermathOdds: scenario.aftermathOdds,
    includeAuthoredMarkers: scenario.population.authoredMarkers,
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
  if (opts.includeStartPlacement) {
    mergeWorldBounds(
      bounds,
      foldBuildingId(
        view,
        opts.includeStartPlacement.template,
        walk(`${origin}:start`, { grid: `city:${scenario.id}:start` }),
      ),
      'add',
    );
  }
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
    withoutSources: opts.withoutSources,
  });
};

const foldGeneratedSite = (view: Registry, siteId: string, opts: SiteFoldInternalOptions): SiteFoldResult => {
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  if (siteId === 'city') {
    foldGeneratedCity(view, bounds, opts);
  } else if (siteId === 'forest') {
    addNaturalPaletteBlocks(view, bounds, {
      origin: 'generated:forest',
      includeTrees: true,
      includeWater: true,
      withoutSources: opts.withoutSources,
    });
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

export const foldSiteBounds = (registry: Registry, siteId: string, opts: SiteFoldOptions = {}): SiteFoldResult => {
  const compute = (view: Registry): SiteFoldResult => {
    const internalOpts: SiteFoldInternalOptions = { ...opts, cache: createSiteFoldCache() };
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
  if (opts.memo && !opts.includeStartPlacement) {
    const key = `reachability:site:${siteId}:${withoutKey(opts.withoutSources)}`;
    const cached = opts.memo.run(registry, key, compute);
    return {
      bounds: scaleWorldBounds(cached.bounds, 1),
      defaultOutfitMixes: new Set(cached.defaultOutfitMixes),
    };
  }
  return compute(registry);
};

const compiledLayoutAssembly = (
  registry: Registry,
  building: SiteLayoutDef['buildings'][number],
  layout: SiteLayoutDef,
  memo?: RegistryReadMemo,
): CompiledTemplate | undefined => {
  const aftermathOdds = innerAftermathOdds(layout.aftermathOdds, building.aftermathOdds);
  const runCompile = (view: Registry): CompiledTemplate | undefined => {
    const a = view.mapAssemblies.get(building.template);
    return a
      ? compileAssembly(view, a, {
          siteId: layout.id,
          seed: 0,
          ...(building.style === undefined ? {} : { style: building.style }),
          ...(aftermathOdds === undefined ? {} : { aftermathOdds }),
        })
      : undefined;
  };
  const key = `reachability:compiled:asm:${layout.id}:${building.template}:${building.style ?? ''}:${serializeKeyPart(aftermathOdds)}`;
  return memo ? memo.run(registry, key, runCompile) : runCompile(registry);
};

const layoutBuildingTemplate = (
  registry: Registry,
  building: SiteLayoutDef['buildings'][number],
  layout: SiteLayoutDef,
  memo?: RegistryReadMemo,
): CompiledTemplate | undefined => {
  const tpl = registry.templates.get(building.template);
  let compiled: CompiledTemplate | undefined;
  if (tpl && templateResolves(registry, tpl)) {
    compiled = getCompiledTemplate(registry, building.template, memo) ?? compileTemplate(registry, tpl);
  } else if (registry.mapAssemblies.has(building.template)) {
    compiled = compiledLayoutAssembly(registry, building, layout, memo);
  }
  if (!compiled) {
    return undefined;
  }
  const storeys = building.storeys ?? 1;
  return storeys > 1 ? stackTemplate(compiled, storeys) : compiled;
};

/**
 * Resolves the authored block id at a world cell for a start's `fires` or `blockDamage` entries.
 * Returns `undefined` when the start authors neither, avoiding any compilation overhead on normal starts.
 */
export const resolveStartBlockAtCell = (
  registry: Registry,
  start: StartDef,
  memo?: RegistryReadMemo,
): ((cell: Vec3) => string | undefined) | undefined => {
  if ((start.fires?.length ?? 0) === 0 && (start.blockDamage?.length ?? 0) === 0) {
    return undefined;
  }
  const layout = registry.layouts.get(start.site);
  if (!layout) {
    return undefined;
  }
  const placements: { readonly template: CompiledTemplate; readonly origin: Vec3; readonly turn: Turn }[] = [];
  for (const building of layout.buildings) {
    const template = layoutBuildingTemplate(registry, building, layout, memo);
    if (template) {
      placements.push({
        template,
        origin: building.position,
        turn: ((building.rotation / 90) & 3) as Turn,
      });
    }
  }
  if (layout.showroom) {
    const sp = slotPlacement(registry, layout);
    if (sp) {
      placements.push(sp);
    }
  }
  return (cell: Vec3): string | undefined => {
    for (let i = placements.length - 1; i >= 0; i -= 1) {
      const blockIdx = placedBlockAt(placements[i]!, cell);
      if (blockIdx !== undefined) {
        return blockIdx > 0 ? registry.blocks[blockIdx]?.id : undefined;
      }
    }
    if (cell[1] <= layout.ground) {
      return registry.blocks[sitePalette(registry).terrain.grass]?.id;
    }
    return undefined;
  };
};

export const foldSitesAndStartBounds = (params: {
  readonly registry: Registry;
  readonly siteIds: readonly string[];
  readonly start?: StartDef | undefined;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly memo?: RegistryReadMemo | undefined;
  readonly blockAtCell?: ((cell: Vec3) => string | undefined) | undefined;
}): SiteFoldResult => {
  const { registry, siteIds, start, withoutSources, memo, blockAtCell } = params;
  const bounds = createWorldBounds();
  const defaultOutfitMixes = new Set<string>();
  for (const siteId of siteIds) {
    const res = foldSiteBounds(registry, siteId, {
      withoutSources,
      memo,
      includeStartPlacement: start?.site === siteId ? start.placement : undefined,
    });
    mergeWorldBounds(bounds, res.bounds, 'add');
    for (const mix of res.defaultOutfitMixes) {
      defaultOutfitMixes.add(mix);
    }
  }
  if (start) {
    addStartKitBounds(
      { registry, withoutSources },
      bounds,
      start,
      blockAtCell ?? resolveStartBlockAtCell(registry, start),
    );
  }
  return { bounds, defaultOutfitMixes };
};

const addFiniteStock = (
  stocks: Map<string, Stock>,
  boundsMap: Map<string, Rational>,
  stock: Stock,
  count: CountBound,
): void => {
  const key = stockKey(stock);
  const rat = countToRational(count);
  if (rat === undefined) {
    stocks.delete(key);
    boundsMap.delete(key);
  } else {
    stocks.set(key, stock);
    const prev = boundsMap.get(key);
    boundsMap.set(key, prev ? { num: prev.num + rat.num, den: 1n } : rat);
  }
};

const mulBigCount = (count: CountBound, opps: bigint | 'unbounded'): CountBound => {
  if (count === 0 || opps === 0n) {
    return 0;
  }
  if (count === 'unbounded' || opps === 'unbounded') {
    return 'unbounded';
  }
  const prod = BigInt(count) * opps;
  return prod <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(prod) : 'unbounded';
};

const addBlockRepairOpp = (
  registry: Registry,
  bounds: WorldBounds,
  recipe: NonNullable<ReturnType<Registry['recipes']['get']>>,
  stockMaps: { readonly finiteStocks: Map<string, Stock>; readonly finiteStockBounds: Map<string, Rational> },
): void => {
  const { repair } = recipe;
  if (!repair?.block) {
    return;
  }
  const dmg = bounds.blockDamagePoints.get(repair.block);
  const blockIdx = registry.blockIds.get(repair.block);
  const blockDef = blockIdx === undefined ? undefined : registry.blocks[blockIdx];
  const durability = blockDef ? registry.blockMaterials.get(blockDef.material)?.durability : undefined;
  if (dmg === undefined || dmg <= 0 || durability === undefined) {
    return;
  }
  const ceiling = safeRepairCeiling(registry, recipe);
  const opps = repairOpportunitiesForGap(entityOrBlockRepairGap(dmg, ceiling, durability), repair.amount, durability);
  addFiniteStock(
    stockMaps.finiteStocks,
    stockMaps.finiteStockBounds,
    repairOpportunityStock(`block:${repair.block}`, recipe.id),
    mulBigCount(1, opps),
  );
};

const addRepairOppForRecipe = (
  registry: Registry,
  bounds: WorldBounds,
  recipe: NonNullable<ReturnType<Registry['recipes']['get']>>,
  stockMaps: { readonly finiteStocks: Map<string, Stock>; readonly finiteStockBounds: Map<string, Rational> },
): void => {
  const { repair } = recipe;
  if (!repair) {
    return;
  }
  const ceiling = safeRepairCeiling(registry, recipe);
  if (repair.entity) {
    const placed = bounds.placed.get(repair.entity);
    const durability = registry.furniture.get(repair.entity)?.breach.durability;
    if (!placed || placed.count === 0 || placed.maxWear <= 0 || durability === undefined) {
      return;
    }
    const damage = Math.min(durability - 1, Math.ceil(placed.maxWear * durability));
    const opps = repairOpportunitiesForGap(
      entityOrBlockRepairGap(damage, ceiling, durability),
      repair.amount,
      durability,
    );
    addFiniteStock(
      stockMaps.finiteStocks,
      stockMaps.finiteStockBounds,
      repairOpportunityStock(`entity:${repair.entity}`, recipe.id),
      mulBigCount(placed.count, opps),
    );
    return;
  }
  if (repair.block) {
    addBlockRepairOpp(registry, bounds, recipe, stockMaps);
    return;
  }
  if ('item' in recipe.result) {
    const itemId = recipe.result.item;
    const entry = bounds.items.get(itemId);
    if (!entry || entry.count === 0 || entry.minCondition >= ceiling) {
      return;
    }
    const opps = repairOpportunitiesForGap(
      itemRepairGap(entry.minCondition, ceiling),
      Math.min(1, repair.amount),
      ceiling,
    );
    addFiniteStock(
      stockMaps.finiteStocks,
      stockMaps.finiteStockBounds,
      repairOpportunityStock(itemId, recipe.id),
      mulBigCount(entry.count, opps),
    );
  }
};

const addInitialRepairOpportunities = (
  registry: Registry,
  bounds: WorldBounds,
  finiteStocks: Map<string, Stock>,
  finiteStockBounds: Map<string, Rational>,
): void => {
  const stockMaps = { finiteStocks, finiteStockBounds };
  for (const recipe of registry.recipes.values()) {
    addRepairOppForRecipe(registry, bounds, recipe, stockMaps);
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
      return bp ? bp.slots.map((slot) => ({ stock: housingPartStock(furnId, slot.id), amount: m.amount })) : [];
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
    readonly finiteStocks: Map<string, Stock>;
    readonly finiteStockBounds: Map<string, Rational>;
    readonly minVesselFill: Map<string, Rational>;
    readonly vesselsWithFilledSource: Set<string>;
    readonly initialPresentItems: Set<string>;
    readonly initialUsableItems: Set<string>;
    readonly initialItemMaxCondition: Map<string, number>;
    readonly initialItemCharge: Map<string, number>;
  },
): void => {
  if (!entry || entry.count === 0) {
    for (const th of thresholds) {
      addFiniteStock(acc.finiteStocks, acc.finiteStockBounds, itemStock(item.id, th), 0);
    }
    if (item.vessel) {
      addFiniteStock(acc.finiteStocks, acc.finiteStockBounds, emptyVesselStock(item.id), 0);
    }
    return;
  }
  acc.initialPresentItems.add(item.id);
  acc.initialItemMaxCondition.set(item.id, entry.maxCondition);
  if (entry.usableCount !== 0) {
    acc.initialUsableItems.add(item.id);
  }
  if (entry.maxCharge !== undefined) {
    acc.initialItemCharge.set(item.id, entry.maxCharge);
  }
  for (const th of thresholds) {
    addFiniteStock(acc.finiteStocks, acc.finiteStockBounds, itemStock(item.id, th), countMeetingThreshold(entry, th));
  }
  if (!item.vessel) {
    return;
  }
  addFiniteStock(acc.finiteStocks, acc.finiteStockBounds, emptyVesselStock(item.id), entry.emptyCount);
  if (entry.filledCount !== 0) {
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
    readonly finiteStocks: Map<string, Stock>;
    readonly finiteStockBounds: Map<string, Rational>;
    readonly minVesselFill: Map<string, Rational>;
    readonly vesselsWithFilledSource: Set<string>;
  },
): {
  readonly initialPresentItems: Set<string>;
  readonly initialUsableItems: Set<string>;
  readonly initialItemMaxCondition: Map<string, number>;
  readonly initialItemCharge: Map<string, number>;
} => {
  const retainedIds = new Set((retainedPolicy ?? []).flatMap((d) => (d.stock.dim === 'item' ? [d.stock.type] : [])));
  const itemThresholds = collectItemThresholds(registry, retainedIds);
  const acc = {
    ...initial,
    initialPresentItems: new Set<string>(),
    initialUsableItems: new Set<string>(),
    initialItemMaxCondition: new Map<string, number>(),
    initialItemCharge: new Map<string, number>(),
  };
  for (const item of registry.items.values()) {
    seedOneItemStock(item, workingBounds.items.get(item.id), itemThresholds.get(item.id) ?? [ZERO_INCLUSIVE], acc);
  }
  return {
    initialPresentItems: acc.initialPresentItems,
    initialUsableItems: acc.initialUsableItems,
    initialItemMaxCondition: acc.initialItemMaxCondition,
    initialItemCharge: acc.initialItemCharge,
  };
};

const seedBlockAndBoardingStocks = (
  registry: Registry,
  workingBounds: WorldBounds,
  boardingsFound: ReadonlyMap<string, CountBound>,
  acc: {
    readonly initialPlacedTypes: Set<string>;
    readonly finiteStocks: Map<string, Stock>;
    readonly finiteStockBounds: Map<string, Rational>;
  },
): void => {
  for (const bType of registry.boardings.keys()) {
    const cnt = boardingsFound.get(bType) ?? 0;
    if (cnt !== 0) {
      acc.initialPlacedTypes.add(`boarding:${bType}`);
    }
    addFiniteStock(acc.finiteStocks, acc.finiteStockBounds, placedStock(`boarding:${bType}`), cnt);
  }
  for (const block of registry.blocks) {
    if (!block || block.id === 'air') {
      continue;
    }
    const cnt = workingBounds.blocks.get(block.id) ?? 0;
    if (cnt !== 0) {
      acc.initialPlacedTypes.add(`block:${block.id}`);
    }
    addFiniteStock(acc.finiteStocks, acc.finiteStockBounds, placedStock(`block:${block.id}`), cnt);
  }
};

const seedPlacedAndWorldStocks = (params: {
  readonly registry: Registry;
  readonly workingBounds: WorldBounds;
  readonly finiteStocks: Map<string, Stock>;
  readonly finiteStockBounds: Map<string, Rational>;
  readonly destructibleMode?: 'all' | 'nonEssentialRemovable' | undefined;
}): Set<string> => {
  const { registry, workingBounds, finiteStocks, finiteStockBounds, destructibleMode = 'all' } = params;
  for (const liquidId of registry.liquids.keys()) {
    addFiniteStock(finiteStocks, finiteStockBounds, liquidStock(liquidId), workingBounds.liquids.get(liquidId) ?? 0);
  }
  const initialPlacedTypes = new Set<string>();
  const boardingsFound = new Map<string, CountBound>();
  for (const furn of registry.furniture.values()) {
    const entry = workingBounds.placed.get(furn.id);
    const cnt = entry?.count ?? 0;
    if (cnt !== 0) {
      initialPlacedTypes.add(furn.id);
    }
    const takeApartCnt =
      destructibleMode === 'nonEssentialRemovable' && entry
        ? minCount(entry.removableCount, entry.nonEssentialCount)
        : cnt;
    addFiniteStock(finiteStocks, finiteStockBounds, placedStock(furn.id), takeApartCnt);
    for (const [bType, bCnt] of entry?.boardings ?? []) {
      boardingsFound.set(bType, addCount(boardingsFound.get(bType) ?? 0, bCnt));
    }
  }
  seedBlockAndBoardingStocks(registry, workingBounds, boardingsFound, {
    initialPlacedTypes,
    finiteStocks,
    finiteStockBounds,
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
  const vehicleOut = extractVehicleSources(registry, workingBounds, withoutSources);
  const housingOut = extractHousingPartOps(registry, workingBounds, withoutSources);
  const generatorAcceptedLiquids = getGeneratorLiquids(registry, memo);

  const hasStrikablePiece =
    workingBounds.placed.size > 0 || [...registry.recipes.values()].some((r) => 'entity' in r.result);
  const hasBashableTerrain = [...workingBounds.blocks.entries()].some(([id, cnt]) => {
    const idx = registry.blockIds.get(id);
    const block = idx === undefined ? undefined : registry.blocks[idx];
    return cnt !== 0 && Boolean(block && registry.blockMaterials.get(block.material)?.breakable);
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
      hasBashableTerrain,
      generatorAcceptedLiquids,
      fittedTanks: vehicleOut.fittedTanks,
      startFireStrengthByBlock: workingBounds.startFireStrengthByBlock,
      embeddedLiquidsByItem: workingBounds.embeddedLiquids,
    }),
  );

  const finiteStocks = new Map<string, Stock>();
  const finiteStockBounds = new Map<string, Rational>();
  const initialMinVesselFill = new Map<string, Rational>(vehicleOut.minVesselFill);
  const initialVesselsWithFilledSource = new Set<string>(vehicleOut.vesselsNeedingEmptyRow);

  const itemSeed = seedItemStocksAndFacts(registry, workingBounds, params.retainedPolicy, {
    finiteStocks,
    finiteStockBounds,
    minVesselFill: initialMinVesselFill,
    vesselsWithFilledSource: initialVesselsWithFilledSource,
  });
  const initialPlacedTypes = seedPlacedAndWorldStocks({
    registry,
    workingBounds,
    finiteStocks,
    finiteStockBounds,
    destructibleMode: params.destructibleMode ?? 'all',
  });
  for (const { stock, count } of [...vehicleOut.vehiclePartStocks.values(), ...housingOut.housingPartStocks.values()]) {
    addFiniteStock(finiteStocks, finiteStockBounds, stock, count);
  }
  addInitialRepairOpportunities(registry, workingBounds, finiteStocks, finiteStockBounds);
  params.expandedBounds?.(workingBounds);

  return {
    registry,
    operations,
    finiteStockBounds,
    finiteStocks,
    initialPresentItems: itemSeed.initialPresentItems,
    initialUsableItems: itemSeed.initialUsableItems,
    initialItemMaxCondition: itemSeed.initialItemMaxCondition,
    initialPlacedTypes,
    initialMinVesselFill,
    initialVesselsWithFilledSource,
    initialDrawableLiquids: workingBounds.drawableLiquids,
    initialLitLights: workingBounds.litLights,
    initialItemCharge: itemSeed.initialItemCharge,
    startingSkills: params.startingSkills,
    startingKnownRecipes: params.startingKnownRecipes,
    startAttributes: params.startAttributes,
    hostileDamageKinds: actorCombat.hostileDamageKinds,
    hasMeleeTarget: actorCombat.hasActorTarget || hasStrikablePiece || hasBashableTerrain,
    hasStrikablePiece,
    hasBashableTerrain,
    retainedPolicy: params.retainedPolicy,
    powerHook: createPowerHook({ registry, bounds: workingBounds, vehicles: vehicleOut.vehicleDescriptors }),
    limits: params.limits,
  };
};
