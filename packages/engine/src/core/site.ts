// A scenario, authored layout or debug world. A site shapes the
// ground, writes its buildings into chunks and says what furniture each column has.
// Everything is a pure function of the seed and position, so chunks can generate in
// any order.

import type { PlacedActorSpawn } from './authoredSite.ts';
import { rectDistance as cellDistance } from './authoredTerrain.mjs';
import type { EntitySpec } from './blockEntities.ts';
import type { SpawnTimeWindowField } from './clock.ts';
import { ColumnIndex, envelopeColumns } from './columnIndex.ts';
import { conditionAt, templateCondition } from './conditionDistribution.ts';
import type { Registry } from './content.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { furnitureSurfacePosition } from './furnitureSurface.ts';
import {
  type LootContext,
  type LootPointSource,
  type LootSpawnPoint,
  lootPointStream,
  lootPointsByColumn,
  type Rolled,
  rollLootParts,
  withLootDepth,
} from './loot.ts';
import type { PublicCartographicFeature } from './publicCartography.ts';
import { Rng } from './random.ts';
import type { FixedLootItemDef, FixedLootOverrideDef, LayoutVehicle } from './schema.ts';
import { spillWear } from './siteSpill.ts';
import type { StageMark } from './stageMarks.ts';
import { type PlacedPiece, type Placement, placedGroundLoot, placedPieces } from './templates.ts';
import type { SiteTerrainPlan } from './terrainPlan.ts';

/** A rectangle of block columns. */
export interface Rect {
  x0: number;
  z0: number;
  /** Exclusive. */
  x1: number;
  z1: number;
}

export const rectsOverlap = (a: Rect, b: Rect): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;
export const rectContains = (outer: Rect, inner: Rect): boolean =>
  inner.x0 >= outer.x0 && inner.z0 >= outer.z0 && inner.x1 <= outer.x1 && inner.z1 <= outer.z1;

/** Blocks from a column to a rectangle; 0 inside. */
export const rectDistance = (r: Rect, x: number, z: number): number => cellDistance(r, x + 0.5, z + 0.5, 1);

export const grow = (r: Rect, by: number): Rect => ({ x0: r.x0 - by, z0: r.z0 - by, x1: r.x1 + by, z1: r.z1 + by });

/** The smallest rectangle holding every one given; at least one must be. */
export const boundingRect = (rects: readonly Rect[]): Rect =>
  rects.reduce((union, next) => ({
    x0: Math.min(union.x0, next.x0),
    z0: Math.min(union.z0, next.z0),
    x1: Math.max(union.x1, next.x1),
    z1: Math.max(union.z1, next.z1),
  }));

/** A piece of furniture and what worldgen put in it. */
export interface FurnitureSpawn {
  spec: EntitySpec;
  loot: Rolled[];
  /** How many leading `loot` items are required fixed stock, which must fit. */
  fixedCount?: number;
  /** Fixed items laid out as a visible pile on the furniture's top surface. */
  surfaceLoot?: Rolled[];
  /** How many leading `surfaceLoot` items are the surface point's fixed stock; the rest its table rolled. */
  surfaceFixedCount?: number;
  /** The share of its durability the piece is placed already worn by; absent places it intact. */
  wear?: number;
  /** A battery's stored energy when it is furnished, as a share of its capacity; absent places it empty. */
  stored?: number;
}

/** The wear a piece is placed with, drawn from its content's range and the placement seed; undefined when intact. */
const rollWear = (registry: Registry, seed: number, spec: EntitySpec): number | undefined => {
  const range = registry.furniture.get(spec.type)?.wear;
  return range && Rng.stream(seed, `wear:${spec.type}:${spec.pos.join(',')}`).range(range.from, range.to);
};

export type ActorSpawn = {
  outfitMix?: string | undefined;
  type: string;
  /** Feet position in world blocks. */
  pos: Vec3;
} & SpawnTimeWindowField;

export interface HordeSpawn {
  id: string;
  type: string;
  /** Feet position in world blocks. */
  pos: Vec3;
  members: number;
  outfitMix?: string | undefined;
  releaseTarget?: Vec3 | undefined;
}

/** Observation only: what the playtest metrics watch for. Nothing in the simulation reads it. */
export interface PlaytestMarks {
  /** Beat areas, in blocks. */
  readonly beats: readonly StageMark[];
  /** Key fixed-loot item ids, keyed by their furniture's anchor block ("x,y,z"). */
  readonly keyLoot: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface Site {
  readonly eventRules?: readonly import('./schema/scenarios.ts').EventRuleDef[];
  readonly practiceExitMark?: string;
  readonly guidance?: import('./schema/guidance.ts').GuidanceDef | undefined;
  /** All buildings in placement order, including those furnished only on column arrival. */
  readonly placements?: readonly Placement[];
  /** Finished authored footprints eligible for world-derived sky transport. */
  readonly authoredPlacements?: readonly Placement[];
  /** An authored site's playtest beats and key fixed loot. */
  readonly playtestMarks?: PlaytestMarks;
  /** Resolved terrain data, independent of gameplay ownership. */
  readonly terrain: SiteTerrainPlan;
  /** Deliberately published roads and tracks, separate from generated blocks and private structures. */
  readonly publicCartography?: readonly PublicCartographicFeature[];
  /** Where the player starts: feet in metres, and a yaw. */
  readonly spawn: { pos: Vec3; yaw: number };
  /** The vehicles parked at the start, in metres; absent on a site with no layout to park them, empty on one that parks
   * none. */
  readonly vehicles?: readonly LayoutVehicle[];
  /** A start facing a showroom prop of this furniture type; undefined when the site shows none. */
  focus?: (furniture: string) => { pos: Vec3; yaw: number } | undefined;
  /** Descriptions include empty containers and do not roll or materialize supply. */
  lootPointsIn: (cx: number, cz: number) => readonly LootSpawnPoint[];
  /** Furniture anchored in the column (cx, cz), with its loot. */
  furnitureIn: (cx: number, cz: number) => FurnitureSpawn[];
  /** Source columns whose furniture or loot destinations intersect the block rectangle. */
  supplySourcesIn: (area: Rect) => readonly (readonly [number, number])[];
  /** Actor spawns anchored in the column, deterministic for the site seed. */
  actorsIn: (cx: number, cz: number) => ActorSpawn[];
  /** Optional group spawns anchored in a single column, deterministic for the site seed. */
  hordesIn?: ((cx: number, cz: number) => HordeSpawn[]) | undefined;
  /** Every actor `actorsIn` hands out, for a check that has no column to ask by; absent on a site that starts none. */
  readonly actorSpawns?: readonly PlacedActorSpawn[];
  /** Every horde `hordesIn` hands out, likewise. */
  readonly hordeSpawns?: readonly HordeSpawn[];
  /** Resolves a population outfit mix at the point an event creates an actor group. */
  outfitMixAt?: ((position: Vec3, explicit?: string | undefined) => string | undefined) | undefined;
}

export type ColumnSource = Pick<Site, 'furnitureIn' | 'lootPointsIn' | 'supplySourcesIn' | 'actorsIn' | 'hordesIn'>;

/**
 * Spatial source ownership is independent of which pieces have arrived or survived. A footprint is filed under every
 * column its area reaches, so a query finds a source whose piece crosses into it from a neighbouring column.
 */
export class SupplyFootprints {
  private readonly entries: ColumnIndex<{ area: Rect; source: readonly [number, number] }>;

  constructor(pieces: readonly Pick<EntitySpec, 'pos' | 'size'>[], points: Iterable<LootSpawnPoint>) {
    const footprint = (pos: Readonly<Vec3>, width: number, depth: number) => ({
      area: { x0: pos[0], z0: pos[2], x1: pos[0] + width, z1: pos[2] + depth },
      source: [toChunk(pos[0]), toChunk(pos[2])] as const,
    });
    this.entries = new ColumnIndex(
      [
        ...pieces.map(({ pos, size }) => footprint(pos, size[0], size[2])),
        ...[...points].map((point) => footprint(point.destination, 1, 1)),
      ],
      ({ area }) => envelopeColumns(area),
    );
  }

  in(area: Rect): readonly (readonly [number, number])[] {
    const sources = new Map<string, readonly [number, number]>();
    for (const entry of this.entries.across(envelopeColumns(area))) {
      if (rectsOverlap(area, entry.area)) {
        sources.set(entry.source.join(','), entry.source);
      }
    }
    return [...sources.values()].sort(([ax, az], [bx, bz]) => ax - bx || az - bz);
  }
}

export const columnArea = (cx: number, cz: number): Rect => ({
  x0: cx * CHUNK,
  z0: cz * CHUNK,
  x1: (cx + 1) * CHUNK,
  z1: (cz + 1) * CHUNK,
});

const pointSupply = (table: string | undefined, items: readonly FixedLootItemDef[]): LootPointSource['supply'] => {
  if (items.length > 0) {
    return { kind: 'fixed', items, ...(table === undefined ? {} : { table }) };
  }
  return table === undefined ? { kind: 'empty' } : { kind: 'table', table };
};

/** The loot context a placement's points start from: the one its site handed down, else its template's own. */
export const placementLootContext = (placement: Placement): LootContext =>
  placement.lootContext ?? placement.template.lootContext;

export const lootSourcesOf = (
  registry: Registry,
  site: string,
  placement: Placement,
  fixedLoot: readonly FixedLootOverrideDef[] = [],
): LootPointSource[] => {
  const context = placementLootContext(placement);
  const building = JSON.stringify([placement.origin, placement.turn]);
  const placed = placedPieces(placement);
  const furniture = placement.template.pieces.flatMap((piece, i) => {
    const world = placed[i]!;
    const override = fixedLoot.find((entry) => entry.at.join(',') === piece.pos.join(','));
    const items = [...(piece.items ?? []), ...(override?.items ?? [])];
    const container = items.filter((item) => item.placement !== 'surface');
    const surface = items.filter((item) => item.placement === 'surface');
    const usage = override?.lootUsage ?? piece.lootUsage;
    const base = {
      site,
      building,
      anchor: piece.pos,
      destination: world.pos,
      context: withLootDepth(context, world.lootDepth, override?.lootTier),
      ...(usage === undefined ? {} : { usage }),
    };
    const sources: LootPointSource[] = [];
    if (registry.furniture.get(piece.furniture)?.container) {
      sources.push({
        ...base,
        channel: 'container',
        position: world.pos,
        supply: pointSupply(piece.loot, container),
        required: container.length > 0,
      });
    }
    if (surface.length > 0) {
      sources.push({
        ...base,
        channel: 'surface',
        position: furnitureSurfacePosition(world),
        supply: { kind: 'fixed', items: surface },
        required: true,
      });
    }
    return sources;
  });
  const ground = placedGroundLoot(placement).map(
    (point, i): LootPointSource => ({
      site,
      building,
      anchor: placement.template.groundLoot![i]!.pos,
      channel: 'ground',
      position: point.pos,
      destination: point.pos,
      context: withLootDepth(context, point.lootDepth),
      ...(point.lootUsage === undefined ? {} : { usage: point.lootUsage }),
      supply: point.supply,
      required: point.supply.kind === 'fixed',
    }),
  );
  return [...furniture, ...ground];
};

export const lootPointsOf = (
  registry: Registry,
  site: string,
  placement: Placement,
  [cx, cz]: readonly [number, number],
): readonly LootSpawnPoint[] => lootPointsByColumn(lootSourcesOf(registry, site, placement)).get(`${cx},${cz}`) ?? [];

/** A placed piece of furniture, with the placement it belongs to and the template cell it was authored at. */
export interface PlacedFurniture {
  readonly placement: Placement;
  readonly piece: PlacedPiece;
  readonly local: Vec3;
}

export const placedFurniture = (placement: Placement): PlacedFurniture[] =>
  placedPieces(placement).map((piece, index) => ({ placement, piece, local: placement.template.pieces[index]!.pos }));

/**
 * Placed furniture as spawns, with loot rolled for each container from a stream of its own, keyed by where it is.
 * Spawns own their positions, since a column index hands the same placed pieces to every query.
 */
export const furnitureSpawns = (
  { seed, registry }: { seed: number; registry: Registry },
  furniture: readonly PlacedFurniture[],
  points: readonly LootSpawnPoint[],
): FurnitureSpawn[] =>
  fillFurnitureLoot(
    registry,
    seed,
    furniture.map(({ placement, piece, local }) => {
      const condition = conditionAt(placement.template, local);
      const wear = spillWear(seed, piece);
      return {
        spec: {
          type: piece.furniture,
          pos: [...piece.pos],
          size: [...piece.size],
          facing: piece.facing,
          ...(piece.tip ? { tip: piece.tip } : {}),
          ...(piece.lock ? { lock: piece.lock } : {}),
          ...(piece.boarding ? { boarding: { ...piece.boarding } } : {}),
          ...(piece.fixed ? { fixed: true as const } : {}),
          ...(condition && registry.furniture.get(piece.furniture)?.window
            ? {
                initialCondition: {
                  value: templateCondition(seed, placement, local),
                  paneThreshold: condition.paneThreshold,
                },
              }
            : {}),
        },
        ...(wear === undefined ? {} : { wear }),
        ...(piece.stored === undefined ? {} : { stored: piece.stored }),
        loot: [],
      };
    }),
    points,
  );

export const fillFurnitureLoot = (
  registry: Registry,
  seed: number,
  spawns: readonly FurnitureSpawn[],
  points: readonly LootSpawnPoint[],
): FurnitureSpawn[] =>
  spawns.map((spawn) => {
    const at = points.filter((point) => point.destination.every((value, axis) => value === spawn.spec.pos[axis]));
    const items = (channel: LootSpawnPoint['channel']) =>
      at
        .filter((point) => point.channel === channel)
        .map((point) => rollLootParts(registry, point, lootPointStream(seed, point)));
    const container = items('container');
    const surface = items('surface');
    const fixed = container.flatMap((part) => part.fixed);
    const surfaceFixed = surface.flatMap((part) => part.fixed);
    const wear = spawn.spec.initialCondition ? undefined : (spawn.wear ?? rollWear(registry, seed, spawn.spec));
    return {
      ...spawn,
      ...(wear === undefined ? {} : { wear }),
      loot: [...fixed, ...container.flatMap((part) => part.rolled)],
      ...(fixed.length > 0 ? { fixedCount: fixed.length } : {}),
      surfaceLoot: [...surfaceFixed, ...surface.flatMap((part) => part.rolled)],
      ...(surfaceFixed.length > 0 ? { surfaceFixedCount: surfaceFixed.length } : {}),
    };
  });

/** One Liang–Barsky clip step: the span of the segment left after this boundary, or none when it misses. */
const clipSpan = (t0: number, t1: number, p: number, q: number): [number, number] | undefined => {
  if (p === 0) {
    return q < 0 ? undefined : [t0, t1];
  }
  const t = q / p;
  if (p < 0) {
    return t > t1 ? undefined : [Math.max(t0, t), t1];
  }
  return t < t0 ? undefined : [t0, Math.min(t1, t)];
};

/** Whether any part of the segment lies inside the rectangle. */
export const segmentEntersRect = (
  [ax, az]: readonly [number, number],
  [bx, bz]: readonly [number, number],
  rect: Rect,
): boolean => {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  for (const [p, q] of [
    [-dx, ax - rect.x0],
    [dx, rect.x1 - ax],
    [-dz, az - rect.z0],
    [dz, rect.z1 - az],
  ] as const) {
    const span = clipSpan(t0, t1, p, q);
    if (!span) {
      return false;
    }
    [t0, t1] = span;
  }
  return true;
};
