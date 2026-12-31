// Qualified guaranteed lower-bound source extraction for composed-site floor checks.
// Walks only guaranteed place asks and chance>=1 compound asks, expands transformed placement trees
// before support/removability checks, excludes essential shelter and random supply, and intersects variants.

import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from '../aftermathOdds.ts';
import { claimed } from '../capabilities.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import type { Registry } from '../content.ts';
import type { Vec3 } from '../coords.ts';
import { liftableFurniture } from '../furnitureMove.ts';
import { defaultFittedEntries } from '../items.ts';
import { type LootContext, type LootDepth, lootDepthOf, withLootDepth } from '../loot.ts';
import { magazineSpec } from '../magazine.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
import type { ComposedSiteDef } from '../schema/scenarios.ts';
import type { StartDef } from '../schema/starts.ts';
import {
  type CompiledTemplate,
  kitSlotChoices,
  placedPieces,
  type Turn,
  templateResolves,
  turned,
} from '../templates.ts';
import {
  addBlockToBounds,
  addCount,
  addPlacedToBounds,
  type CountBound,
  createWorldBounds,
  type ItemSourceBound,
  isAblated,
  isZeroCount,
  mergeWorldBounds,
  minCount,
  type PlacedPieceBound,
  scaleWorldBounds,
  subCount,
  type WorldBounds,
} from './bounds.ts';
import { addFixedLootItemBounds, addStartKitBounds, type LootExtractionContext } from './lootBounds.ts';
import { resolveStartBlockAtCell } from './siteFold.ts';
import { getCompiledMapPiece, getCompiledTemplate, isEssentialShelterPiece } from './staticIndex.ts';

interface VariantChoice {
  readonly group: string;
  readonly variant: number;
}

interface PlacedTreePiece {
  readonly piece: ReturnType<typeof placedPieces>[number];
  readonly inheritedDepth: LootDepth | undefined;
  readonly choices: readonly VariantChoice[];
}

interface PlacementTreeNode {
  readonly pieces: PlacedTreePiece[];
  readonly groundLoot: {
    readonly supply: NonNullable<CompiledTemplate['groundLoot']>[number];
    readonly inheritedDepth: LootDepth | undefined;
  }[];
  readonly blocks: Map<string, number>;
  readonly childGroups: { readonly id: string; readonly variants: PlacementTreeNode[] }[];
}

const boxesCoexist = (a: readonly VariantChoice[], b: readonly VariantChoice[]): boolean => {
  for (const ca of a) {
    for (const cb of b) {
      if (ca.group === cb.group && ca.variant !== cb.variant) {
        return false;
      }
    }
  }
  return true;
};

const restsDirectlyOn = (upper: { pos: Vec3; size: Vec3 }, lower: { pos: Vec3; size: Vec3 }): boolean => {
  if (upper.pos[1] !== lower.pos[1] + lower.size[1]) {
    return false;
  }
  const overlapX = upper.pos[0] < lower.pos[0] + lower.size[0] && lower.pos[0] < upper.pos[0] + upper.size[0];
  const overlapZ = upper.pos[2] < lower.pos[2] + lower.size[2] && lower.pos[2] < upper.pos[2] + upper.size[2];
  return overlapX && overlapZ;
};

const buildSupportersByPiece = (entries: readonly PlacedTreePiece[]): number[][] => {
  const n = entries.length;
  const supportersOf: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      if (
        i !== j &&
        boxesCoexist(entries[i]!.choices, entries[j]!.choices) &&
        restsDirectlyOn(entries[j]!.piece, entries[i]!.piece)
      ) {
        supportersOf[i]!.push(j);
      }
    }
  }
  return supportersOf;
};

const evaluateGuaranteedRemovability = (
  registry: Registry,
  entries: readonly PlacedTreePiece[],
): Map<PlacedTreePiece, boolean> => {
  const n = entries.length;
  const selfEligible = entries.map((e) => {
    if (isEssentialShelterPiece(registry, e.piece)) {
      return false;
    }
    const def = registry.furniture.get(e.piece.furniture);
    return def !== undefined && (def.takeApart !== undefined || (!e.piece.fixed && liftableFurniture(def)));
  });
  const supportersOf = buildSupportersByPiece(entries);
  const removable = new Array<boolean>(n).fill(false);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < n; i += 1) {
      if (!removable[i] && selfEligible[i] && supportersOf[i]!.every((above) => removable[above])) {
        removable[i] = true;
        changed = true;
      }
    }
  }
  return new Map(entries.map((entry, i) => [entry, removable[i]!]));
};

const collectTreePieces = (node: PlacementTreeNode, out: PlacedTreePiece[]): void => {
  for (const p of node.pieces) {
    out.push(p);
  }
  for (const group of node.childGroups) {
    for (const variant of group.variants) {
      collectTreePieces(variant, out);
    }
  }
};

const compileLeafToNode = (
  view: Registry,
  compiled: CompiledTemplate,
  opts: {
    readonly origin: Vec3;
    readonly turn: Turn;
    readonly inheritedDepth: LootDepth | undefined;
    readonly choices: readonly VariantChoice[];
  },
): PlacementTreeNode => {
  const blocks = new Map<string, number>();
  for (let i = 0; i < compiled.blocks.length; i += 1) {
    if (compiled.ground?.[i] === 1) {
      continue;
    }
    const id = view.blocks[compiled.blocks[i]!]?.id;
    if (id && id !== 'air') {
      blocks.set(id, (blocks.get(id) ?? 0) + 1);
    }
  }
  const pieces: PlacedTreePiece[] = placedPieces({
    template: compiled,
    origin: opts.origin,
    turn: opts.turn,
  }).map((piece) => ({
    piece,
    inheritedDepth: opts.inheritedDepth,
    choices: opts.choices,
  }));
  const groundLoot = (compiled.groundLoot ?? []).map((supply) => ({ supply, inheritedDepth: opts.inheritedDepth }));
  return { pieces, groundLoot, blocks, childGroups: [] };
};

const placedChildOrigin = (params: {
  readonly parentSize: Vec3;
  readonly parentOrigin: Vec3;
  readonly parentTurn: Turn;
  readonly at: Vec3;
  readonly size: Vec3;
}): Vec3 => {
  const { parentSize, parentOrigin, parentTurn, at, size } = params;
  const [ax, az] = turned(parentSize, parentTurn, at[0], at[2]);
  const [bx, bz] = turned(parentSize, parentTurn, at[0] + size[0] - 1, at[2] + size[2] - 1);
  return [parentOrigin[0] + Math.min(ax, bx), parentOrigin[1] + at[1], parentOrigin[2] + Math.min(az, bz)];
};

const rotatedSeamSize = (view: Registry, pieceId: string, turn: Turn): Vec3 => {
  const seamPiece = view.mapPieces.get(pieceId);
  if (!seamPiece) {
    return [1, 1, 1];
  }
  return turn % 2 === 0 ? [...seamPiece.size] : [seamPiece.size[2], seamPiece.size[1], seamPiece.size[0]];
};

interface ExpandTreeOpts {
  readonly origin: Vec3;
  readonly turn: Turn;
  readonly inheritedDepth: LootDepth | undefined;
  readonly odds: AftermathOdds | undefined;
  readonly choices: readonly VariantChoice[];
  readonly ancestors: readonly string[];
  readonly memo?: RegistryReadMemo | undefined;
}

const expandAssemblyChildGroups = (
  view: Registry,
  assembly: NonNullable<ReturnType<Registry['mapAssemblies']['get']>>,
  style: string | undefined,
  opts: ExpandTreeOpts,
): PlacementTreeNode['childGroups'] => {
  const nextOdds = innerAftermathOdds(opts.odds, assembly.aftermathOdds);
  const childDepth = assembly.lootContext.lowerTiers === true ? lootDepthOf(assembly.lootContext) : opts.inheritedDepth;
  const nextAncestors = [...opts.ancestors, assembly.id];
  const childGroups: PlacementTreeNode['childGroups'] = [];
  for (const slot of assembly.slots) {
    const groupId = `${assembly.id}:${slot.id}:${opts.choices.map((c) => `${c.group}=${c.variant}`).join(',')}`;
    const validChoices = kitSlotChoices(view, slot).filter((c) => aftermathWeight(view, c, nextOdds) > 0);
    const slotOrigin = placedChildOrigin({
      parentSize: assembly.size,
      parentOrigin: opts.origin,
      parentTurn: opts.turn,
      at: slot.at,
      size: slot.size,
    });
    const slotTurn = ((opts.turn + slot.turn) % 4) as Turn;
    const variants = validChoices.map((choice, vIdx) =>
      expandTree(
        view,
        { kind: choice.ref.kind, id: choice.ref.id, style: choice.ref.style ?? style },
        {
          origin: slotOrigin,
          turn: slotTurn,
          inheritedDepth: childDepth,
          odds: nextOdds,
          choices: [...opts.choices, { group: groupId, variant: vIdx }],
          ancestors: nextAncestors,
          memo: opts.memo,
        },
      ),
    );
    if (variants.length > 0) {
      childGroups.push({ id: groupId, variants });
    }
  }
  for (const join of assembly.joins) {
    const joinOrigin = placedChildOrigin({
      parentSize: assembly.size,
      parentOrigin: opts.origin,
      parentTurn: opts.turn,
      at: join.seam.at,
      size: rotatedSeamSize(view, join.seam.piece, join.seam.turn),
    });
    const joinTurn = ((opts.turn + join.seam.turn) % 4) as Turn;
    const seamNode = expandTree(
      view,
      { kind: 'piece', id: join.seam.piece, style },
      {
        origin: joinOrigin,
        turn: joinTurn,
        inheritedDepth: childDepth,
        odds: nextOdds,
        choices: opts.choices,
        ancestors: nextAncestors,
        memo: opts.memo,
      },
    );
    childGroups.push({ id: `${assembly.id}:seam_${join.id}`, variants: [seamNode] });
  }
  return childGroups;
};

const expandTree = (
  view: Registry,
  ref: { readonly kind: 'template' | 'assembly' | 'piece'; readonly id: string; readonly style?: string | undefined },
  opts: ExpandTreeOpts,
): PlacementTreeNode => {
  if (ref.kind === 'piece') {
    const compiled = getCompiledMapPiece(view, ref.id, ref.style, opts.memo);
    return compiled
      ? compileLeafToNode(view, compiled, opts)
      : { pieces: [], groundLoot: [], blocks: new Map(), childGroups: [] };
  }
  const tpl = ref.kind === 'template' ? view.templates.get(ref.id) : undefined;
  if (tpl && templateResolves(view, tpl)) {
    const compiled = getCompiledTemplate(view, ref.id, opts.memo);
    return compiled
      ? compileLeafToNode(view, compiled, opts)
      : { pieces: [], groundLoot: [], blocks: new Map(), childGroups: [] };
  }
  const assembly = view.mapAssemblies.get(ref.id);
  if (!assembly || opts.ancestors.includes(assembly.id)) {
    return { pieces: [], groundLoot: [], blocks: new Map(), childGroups: [] };
  }
  return {
    pieces: [],
    groundLoot: [],
    blocks: new Map(),
    childGroups: expandAssemblyChildGroups(view, assembly, ref.style, opts),
  };
};

const countAtLeastLevel = (entry: ItemSourceBound, lvl: number): CountBound => {
  let sum: CountBound = 0;
  for (const [cond, cnt] of entry.conditionBands) {
    if (cond >= lvl) {
      sum = addCount(sum, cnt);
    }
  }
  return sum;
};

const intersectConditionBands = (entries: readonly ItemSourceBound[]): Map<number, CountBound> => {
  const levels = [...new Set(entries.flatMap((e) => [...e.conditionBands.keys()]))].sort((a, b) => b - a);
  const out = new Map<number, CountBound>();
  let prevCum: CountBound = 0;
  for (const lvl of levels) {
    let minAtLeast: CountBound = 'unbounded';
    for (const entry of entries) {
      minAtLeast = minCount(minAtLeast, countAtLeastLevel(entry, lvl));
    }
    if (minAtLeast === 'overflow' || prevCum === 'overflow') {
      out.set(lvl, 'overflow');
      prevCum = 'overflow';
    } else if (minAtLeast === 'unbounded') {
      out.set(lvl, 'unbounded');
      prevCum = 'unbounded';
    } else if (prevCum !== 'unbounded') {
      const diff = subCount(minAtLeast, prevCum);
      if (!isZeroCount(diff)) {
        out.set(lvl, diff);
        prevCum = minAtLeast;
      }
    }
  }
  return out;
};

const intersectOptionalMin = (
  entries: readonly ItemSourceBound[],
  pick: (e: ItemSourceBound) => number | undefined,
): number | undefined => {
  let out: number | undefined;
  for (const e of entries) {
    const val = pick(e);
    if (val === undefined) {
      return undefined;
    }
    out = out === undefined ? val : Math.min(out, val);
  }
  return out;
};

const intersectItemBounds = (entries: readonly ItemSourceBound[]): ItemSourceBound | undefined => {
  let count: CountBound = 'unbounded';
  let usableCount: CountBound = 'unbounded';
  let emptyCount: CountBound = 'unbounded';
  let filledCount: CountBound = 'unbounded';
  let minCondition = 0;
  let maxCondition = 1;
  for (const e of entries) {
    count = minCount(count, e.count);
    usableCount = minCount(usableCount, e.usableCount);
    emptyCount = minCount(emptyCount, e.emptyCount);
    filledCount = minCount(filledCount, e.filledCount);
    minCondition = Math.max(minCondition, e.minCondition);
    maxCondition = Math.min(maxCondition, e.maxCondition);
  }
  if (count === 0) {
    return undefined;
  }
  const minFillByLiquid = new Map<string, number>();
  for (const [liq, vol] of entries[0]!.minFillByLiquid) {
    if (entries.every((e) => e.minFillByLiquid.has(liq))) {
      minFillByLiquid.set(liq, Math.max(vol, ...entries.map((e) => e.minFillByLiquid.get(liq)!)));
    }
  }
  const filledLiquids = new Set<string>();
  for (const liq of entries[0]!.filledLiquids) {
    if (entries.every((e) => e.filledLiquids.has(liq))) {
      filledLiquids.add(liq);
    }
  }
  return {
    count,
    usableCount,
    minCondition,
    maxCondition,
    emptyCount,
    filledCount,
    minFillByLiquid,
    filledLiquids,
    maxCharge: intersectOptionalMin(entries, (e) => e.maxCharge),
    maxRawCharge: intersectOptionalMin(entries, (e) => e.maxRawCharge),
    conditionBands: intersectConditionBands(entries),
    origins: new Set(entries[0]!.origins),
  };
};

const intersectPlacedBounds = (entries: readonly PlacedPieceBound[]): PlacedPieceBound | undefined => {
  let count: CountBound = 'unbounded';
  let removableCount: CountBound = 'unbounded';
  let nonEssentialCount: CountBound = 'unbounded';
  for (const e of entries) {
    count = minCount(count, e.count);
    removableCount = minCount(removableCount, e.removableCount);
    nonEssentialCount = minCount(nonEssentialCount, e.nonEssentialCount);
  }
  if (count === 0) {
    return undefined;
  }
  const boardings = new Map<string, CountBound>();
  for (const [bType, cnt] of entries[0]!.boardings) {
    let minB = cnt;
    for (const e of entries.slice(1)) {
      minB = minCount(minB, e.boardings.get(bType) ?? 0);
    }
    if (minB !== 0) {
      boardings.set(bType, minB);
    }
  }
  return {
    count,
    removableCount,
    nonEssentialCount,
    maxWear: Math.min(...entries.map((e) => e.maxWear)),
    locks: new Set([...entries[0]!.locks].filter((l) => entries.every((e) => e.locks.has(l)))),
    lockedLocks: new Set([...entries[0]!.lockedLocks].filter((l) => entries.every((e) => e.lockedLocks.has(l)))),
    boardings,
    spillDamageKinds: new Set(),
    origins: new Set(entries[0]!.origins),
  };
};

const intersectCountMaps = (maps: readonly ReadonlyMap<string, CountBound>[], out: Map<string, CountBound>): void => {
  const first = maps[0]!;
  for (const [key, cnt] of first) {
    const minVal = maps.slice(1).reduce<CountBound>((acc, m) => minCount(acc, m.get(key) ?? 0), cnt);
    if (minVal !== 0) {
      out.set(key, minVal);
    }
  }
};

const intersectNamedEntries = <T>(
  maps: readonly ReadonlyMap<string, T>[],
  combine: (entries: readonly T[]) => T | undefined,
  out: Map<string, T>,
): void => {
  const first = maps[0]!;
  for (const [key] of first) {
    const entries = maps.map((m) => m.get(key)).filter((e): e is T => e !== undefined);
    if (entries.length !== maps.length) {
      continue;
    }
    const merged = combine(entries);
    if (merged !== undefined) {
      out.set(key, merged);
    }
  }
};

/** Componentwise qualified minimum across mutually exclusive variants; never intersects raw IDs first. */
export const intersectQualifiedBounds = (branches: readonly WorldBounds[]): WorldBounds => {
  if (branches.length === 0) {
    return createWorldBounds();
  }
  if (branches.length === 1) {
    return scaleWorldBounds(branches[0]!, 1);
  }
  const out = createWorldBounds();
  intersectNamedEntries(
    branches.map((b) => b.items),
    intersectItemBounds,
    out.items,
  );
  intersectNamedEntries(
    branches.map((b) => b.placed),
    intersectPlacedBounds,
    out.placed,
  );
  intersectCountMaps(
    branches.map((b) => b.blocks),
    out.blocks,
  );
  intersectCountMaps(
    branches.map((b) => b.liquids),
    out.liquids,
  );
  for (const liq of branches[0]!.drawableLiquids) {
    if (branches.every((b) => b.drawableLiquids.has(liq))) {
      out.drawableLiquids.add(liq);
    }
  }
  return out;
};

const minGuaranteedMagazineLoad = (
  registry: Registry,
  row: NonNullable<CompiledTemplate['pieces'][number]['items']>[number],
): number | undefined => {
  if (row.load !== undefined) {
    return row.load;
  }
  const def = registry.items.get(row.item);
  if (!def) {
    return undefined;
  }
  const magType = magazineSpec(registry, row.item)
    ? row.item
    : (row.fitted?.magazine ?? defaultFittedEntries(registry, def).find((e) => e.slot === 'magazine')?.item);
  const mag = magType ? magazineSpec(registry, magType) : undefined;
  if (!mag) {
    return undefined;
  }
  const spread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  return spread === undefined ? 0 : Math.min(mag.capacity, Math.max(0, Math.round(spread[0] * mag.capacity)));
};

const addDeterministicFixedRows = (params: {
  readonly lootCtx: LootExtractionContext;
  readonly target: WorldBounds;
  readonly rows: readonly NonNullable<CompiledTemplate['pieces'][number]['items']>[number][];
  readonly context: LootContext;
  readonly origin: string;
}): void => {
  const { lootCtx, target, rows, context, origin } = params;
  for (const row of rows) {
    const load = minGuaranteedMagazineLoad(lootCtx.registry, row);
    const deterministic = {
      ...row,
      cartridgeOdds: undefined,
      ...(load === undefined ? {} : { load }),
      ...(row.condition !== undefined && row.condition <= 0 ? { liquidContents: { kind: 'empty' as const } } : {}),
    };
    addFixedLootItemBounds(lootCtx, target, deterministic, { context, origin });
  }
};

const foldGuaranteedPiece = (params: {
  readonly view: Registry;
  readonly entry: PlacedTreePiece;
  readonly lootCtx: LootExtractionContext;
  readonly bounds: WorldBounds;
  readonly opts: {
    readonly buildingLootContext: LootContext;
    readonly removableByPiece: ReadonlyMap<PlacedTreePiece, boolean>;
    readonly origin: string;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  };
}): void => {
  const { view, entry, lootCtx, bounds, opts } = params;
  const { piece } = entry;
  const removable = opts.removableByPiece.get(entry) ?? false;
  const essential = isEssentialShelterPiece(view, piece);
  if (!isAblated(opts.withoutSources, 'furniture', piece.furniture)) {
    addPlacedToBounds(bounds, {
      furniture: piece.furniture,
      count: 1,
      removable,
      nonEssential: !essential && removable,
      wear: piece.wear,
      lockId: piece.lock?.id,
      lockedLockId: piece.lock?.locked ? piece.lock.id : undefined,
      boardingType: piece.boarding?.type,
      origin: opts.origin,
    });
  }
  if (!piece.items?.length) {
    return;
  }
  const base = withLootDepth(opts.buildingLootContext, piece.lootDepth ?? entry.inheritedDepth);
  const context: LootContext = piece.lootUsage === undefined ? base : { ...base, usage: [...piece.lootUsage] };
  addDeterministicFixedRows({ lootCtx, target: bounds, rows: piece.items, context, origin: opts.origin });
};

const foldGuaranteedNode = (
  view: Registry,
  node: PlacementTreeNode,
  opts: {
    readonly buildingLootContext: LootContext;
    readonly removableByPiece: ReadonlyMap<PlacedTreePiece, boolean>;
    readonly origin: string;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): WorldBounds => {
  const bounds = createWorldBounds();
  const lootCtx: LootExtractionContext = { registry: view, withoutSources: opts.withoutSources };
  for (const [blockId, cnt] of node.blocks) {
    if (!isAblated(opts.withoutSources, 'block', blockId)) {
      addBlockToBounds(bounds, blockId, cnt, opts.origin);
    }
  }
  for (const entry of node.pieces) {
    foldGuaranteedPiece({ view, entry, lootCtx, bounds, opts });
  }
  for (const { supply: gl, inheritedDepth } of node.groundLoot) {
    if (gl.supply.kind !== 'fixed') {
      continue;
    }
    const base = withLootDepth(opts.buildingLootContext, gl.lootDepth ?? inheritedDepth);
    const context: LootContext = gl.lootUsage === undefined ? base : { ...base, usage: [...gl.lootUsage] };
    addDeterministicFixedRows({ lootCtx, target: bounds, rows: gl.supply.items, context, origin: opts.origin });
  }
  for (const group of node.childGroups) {
    const branches = group.variants.map((variant) => foldGuaranteedNode(view, variant, opts));
    mergeWorldBounds(bounds, intersectQualifiedBounds(branches), 'add');
  }
  return bounds;
};

const resolveBuildingKind = (view: Registry, id: string): 'template' | 'assembly' | undefined => {
  if (view.templates.has(id)) {
    return 'template';
  }
  return view.mapAssemblies.has(id) ? 'assembly' : undefined;
};

const guaranteedBuildingBounds = (
  view: Registry,
  id: string,
  style: string | undefined,
  opts: {
    readonly siteContext: LootContext;
    readonly odds: AftermathOdds | undefined;
    readonly origin: string;
    readonly withoutSources?: ReadonlySet<string> | undefined;
    readonly memo?: RegistryReadMemo | undefined;
  },
): WorldBounds => {
  const kind = resolveBuildingKind(view, id);
  if (!kind) {
    return createWorldBounds();
  }
  const rootCtx =
    (kind === 'template' ? view.templates.get(id)?.lootContext : view.mapAssemblies.get(id)?.lootContext) ??
    opts.siteContext;
  const buildingLootContext: LootContext = { usage: rootCtx.usage, tier: opts.siteContext.tier };
  const tree = expandTree(
    view,
    { kind, id, style },
    {
      origin: [0, 0, 0],
      turn: 0,
      inheritedDepth: undefined,
      odds: opts.odds,
      choices: [],
      ancestors: [],
      memo: opts.memo,
    },
  );
  const allPieces: PlacedTreePiece[] = [];
  collectTreePieces(tree, allPieces);
  const removableByPiece = evaluateGuaranteedRemovability(view, allPieces);
  return foldGuaranteedNode(view, tree, {
    buildingLootContext,
    removableByPiece,
    origin: opts.origin,
    withoutSources: opts.withoutSources,
  });
};

const guaranteedRefBounds = (
  view: Registry,
  ref: {
    readonly template?: string | undefined;
    readonly pool?: string | undefined;
    readonly style?: string | undefined;
  },
  opts: {
    readonly siteContext: LootContext;
    readonly odds: AftermathOdds | undefined;
    readonly origin: string;
    readonly withoutSources?: ReadonlySet<string> | undefined;
    readonly memo?: RegistryReadMemo | undefined;
  },
): WorldBounds => {
  if (ref.template) {
    return guaranteedBuildingBounds(view, ref.template, ref.style, opts);
  }
  if (ref.pool) {
    const pool = view.mapPools.get(ref.pool);
    if (!pool) {
      return createWorldBounds();
    }
    const eligible = pool.choices.filter((c) => c.weight > 0 || (c.atLeast ?? 0) > 0);
    return intersectQualifiedBounds(
      eligible.map((choice) => guaranteedBuildingBounds(view, choice.ref.id, choice.ref.style, opts)),
    );
  }
  return createWorldBounds();
};

const foldGuaranteedAsk = (params: {
  readonly view: Registry;
  readonly scenario: ComposedSiteDef;
  readonly ask: ComposedSiteDef['asks'][number];
  readonly bounds: WorldBounds;
  readonly baseOpts: {
    readonly siteContext: LootContext;
    readonly odds: AftermathOdds | undefined;
    readonly origin: string;
    readonly withoutSources?: ReadonlySet<string> | undefined;
    readonly memo?: RegistryReadMemo | undefined;
  };
}): void => {
  const { view, scenario, ask, bounds, baseOpts } = params;
  if (ask.kind === 'place') {
    mergeWorldBounds(
      bounds,
      guaranteedRefBounds(view, ask, { ...baseOpts, origin: `scenarios:${scenario.id}:place:${ask.id}` }),
      'add',
    );
    return;
  }
  if (ask.kind !== 'compound' || (ask.chance ?? 1) < 1) {
    return;
  }
  const compoundOrigin = `scenarios:${scenario.id}:compound:${ask.id}`;
  if (ask.paving?.surface && !isAblated(baseOpts.withoutSources, 'block', ask.paving.surface)) {
    addBlockToBounds(bounds, ask.paving.surface, 1, compoundOrigin);
  }
  for (const child of ask.children) {
    mergeWorldBounds(bounds, guaranteedRefBounds(view, child, { ...baseOpts, origin: compoundOrigin }), 'add');
  }
};

export const extractGuaranteedSiteBounds = (params: {
  readonly registry: Registry;
  readonly scenario: ComposedSiteDef;
  readonly start: StartDef;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly memo?: RegistryReadMemo | undefined;
}): WorldBounds => {
  const { registry, scenario, start, withoutSources, memo } = params;
  const withoutKey = withoutSources?.size ? [...withoutSources].sort(compareCodeUnits).join(',') : '';
  const compute = (view: Registry): WorldBounds => {
    const regScenario = view.scenarios.get(scenario.id);
    const viewScenario = regScenario?.kind === 'composedSite' ? regScenario : scenario;
    const viewStart = view.starts.get(start.id) ?? start;
    const bounds = createWorldBounds();
    const baseOpts = {
      siteContext: viewScenario.lootContext,
      odds: viewScenario.aftermathOdds,
      origin: `scenarios:${viewScenario.id}`,
      withoutSources,
      memo,
    };
    for (const ask of viewScenario.asks) {
      foldGuaranteedAsk({ view, scenario: viewScenario, ask, bounds, baseOpts });
    }
    addStartKitBounds(
      { registry: view, withoutSources },
      bounds,
      viewStart,
      resolveStartBlockAtCell(view, viewStart, memo),
    );
    return bounds;
  };
  const matchesRegistry = registry.scenarios.get(scenario.id) === scenario && registry.starts.get(start.id) === start;
  if (memo && matchesRegistry) {
    return scaleWorldBounds(
      memo.run(registry, `reachability:guaranteed:${scenario.id}:${start.id}:${withoutKey}`, compute),
      1,
    );
  }
  return compute(registry);
};
