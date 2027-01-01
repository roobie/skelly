import { inPolygon, type LayoutPoint } from './authoredLayout.ts';
import { groundIndex, LOT_BLEND_M, LOT_REACH_M, lotBlendDistance, smoothstep } from './authoredTerrain.mjs';
import type { Chunk } from './chunk.ts';
import { ColumnIndex, touchedColumns } from './columnIndex.ts';
import { CHUNK, toChunk } from './coords.ts';
import { simplexNoise2 } from './random.ts';
import type { ContentFile, SiteLayoutDef } from './schema.ts';
import { rectDistance as floorDistance, type Rect } from './site.ts';
import { stampPlacement } from './templates.ts';
import type { TerrainPlacement } from './terrainPlan.ts';
import { TrackSegments } from './trackIndex.ts';
import { leafLitterAt, type Placed, stampTrees, TreeIndex, type TreePlacement } from './vegetation.ts';
import type { Surface } from './worldgen.ts';

/** One steps way: the ground climbs in half-metre treads from the road connection to a door above it; see
 * `packages/engine/src/core/lotApproach.ts`, `layoutApproaches`. */
export interface GroundApproach {
  /** The road connection and the doorstep, in metres. */
  readonly from: LayoutPoint;
  readonly to: LayoutPoint;
  /** The way's width in metres. */
  readonly width: number;
  /** The tread surface's block, resolved as a track's surface is. */
  readonly surface: number | undefined;
  /** The ground at the doorstep, in metres. */
  readonly floor: number;
}

export interface AuthoredGroundData {
  readonly blockSize: number;
  readonly seed: number;
  readonly topography: NonNullable<ContentFile['siteGeneration']>[number]['topography'];
  readonly layout: Pick<SiteLayoutDef, 'bounds' | 'ground' | 'terrain' | 'water' | 'yards'>;
  readonly tracks: readonly {
    readonly points: readonly (readonly [number, number])[];
    readonly width: number;
    surface: number | undefined;
  }[];
  /** Surfaced ground in metres. It only replaces the top block, so it follows the land; a track crossing it keeps its
   * own surface. */
  readonly paving: readonly { readonly rect: Rect; readonly surface: number | undefined }[];
  /** The declared approaches whose kind is steps; trails arrive as tracks. */
  readonly approaches: readonly GroundApproach[];
  /** Buildings' footprints and parked vehicles' outlines in metres, whose ground and lot reach no noise moves. */
  readonly protectedOutlines: readonly Rect[];
  readonly spawnPoints: readonly [number, number][];
  readonly lots: readonly { rect: Rect; floor: number; key: string }[];
  readonly catalogue: CatalogueFloor | undefined;
}

export function createAuthoredGround(data: AuthoredGroundData) {
  const { blockSize: s, seed, topography, protectedOutlines, layout, spawnPoints, lots, catalogue, tracks } = data;
  const shaped = groundIndex(layout, lots, CHUNK * s);
  const columnSpanMetres = CHUNK * s;
  const columnsOf = (centre: Rect, reach: number): Rect =>
    touchedColumns(
      { x0: centre.x0 - reach, z0: centre.z0 - reach, x1: centre.x1 + reach, z1: centre.z1 + reach },
      columnSpanMetres,
    );
  // Noise keeps off a lot's whole reach and fades in past it, so the ground a lot shapes is built exactly as levelled
  // and the shared walk test reads the built step; see `authoredLayout.ts`, `walkableAround`.
  const buildingReach = topography.buildingMarginMetres + LOT_REACH_M + s;
  const noiseBuildings = new ColumnIndex(protectedOutlines, (rect) => columnsOf(rect, buildingReach));
  const spawnReach = topography.spawnMarginMetres + s;
  const noiseSpawns = new ColumnIndex(spawnPoints, ([x, z]) => columnsOf({ x0: x, z0: z, x1: x, z1: z }, spawnReach));
  // The tracks come first, so a track's position in this index is its position in `tracks`. A steps way keeps even
  // shoulders like a road, so its banks read as cut ground rather than noise.
  const ways = new TrackSegments(
    [
      ...tracks,
      ...data.approaches.map((approach) => ({ points: [approach.from, approach.to], width: approach.width })),
    ],
    s,
    topography.roadShoulderMetres,
  );
  const buildingWeight = (buildings: readonly Rect[], xm: number, zm: number): number => {
    let weight = 1;
    for (const rect of buildings) {
      const distance = Math.max(0, lotBlendDistance(rect, xm, zm) - LOT_BLEND_M);
      const candidate =
        topography.buildingMarginMetres === 0
          ? Number(distance > 0)
          : smoothstep(Math.min(1, distance / topography.buildingMarginMetres));
      weight = Math.min(weight, candidate);
      if (weight === 0) {
        return 0;
      }
    }
    return weight;
  };
  const shoulderWeight = (clearance: number): number =>
    topography.roadShoulderMetres === 0
      ? Number(clearance > 0)
      : smoothstep(Math.min(1, Math.max(0, clearance) / topography.roadShoulderMetres));
  const spawnWeight = (spawns: readonly [number, number][], xm: number, zm: number): number => {
    let weight = 1;
    for (const [spawnX, spawnZ] of spawns) {
      // Measured from the column's cell, so the column a spawn stands in keeps its profile exactly.
      const distance = Math.hypot(
        Math.max(0, Math.abs(xm - spawnX) - s / 2),
        Math.max(0, Math.abs(zm - spawnZ) - s / 2),
      );
      const candidate =
        topography.spawnMarginMetres === 0
          ? Number(distance > 0)
          : smoothstep(Math.min(1, distance / topography.spawnMarginMetres));
      weight = Math.min(weight, candidate);
      if (weight === 0) {
        return 0;
      }
    }
    return weight;
  };
  /** How much the ground may move off its profile here: none on a lot's reach or a spawn's column, fully past them. */
  const heldWeight = (xm: number, zm: number): number => {
    const [cx, cz] = [toChunk(Math.floor(xm / s)), toChunk(Math.floor(zm / s))];
    return Math.min(buildingWeight(noiseBuildings.in(cx, cz), xm, zm), spawnWeight(noiseSpawns.in(cx, cz), xm, zm));
  };
  /**
   * The profile levelled across the tracks to their centrelines: the profile at a track's nearest point on the surface,
   * blending back to the column's own over the shoulder, so a road on a hillside is a cut shelf, not a tilted strip.
   * Where two tracks' shoulders overlap, at a junction or between close roads, the shelf is the mean of each track's
   * centreline weighted by its pull: taking only the nearest track would jump between two heights where the nearest
   * changes, a ledge no walker climbs. One track keeps its own nearest point, so a vertex on a straight road adds no
   * second shelf. A lot's or a spawn's ground keeps its profile, as it keeps off noise.
   */
  const levelled = (profile: number, xm: number, zm: number, held: number): number => {
    if (held === 0) {
      return profile;
    }
    let pull = 0;
    let total = 0;
    let sum = 0;
    ways.eachNearest(xm, zm, tracks.length, (at, clearance) => {
      const weight = clearance >= topography.roadShoulderMetres ? 0 : 1 - shoulderWeight(clearance);
      if (weight > 0) {
        pull = Math.max(pull, weight);
        total += weight;
        sum += weight * shaped.height(at, profile);
      }
    });
    return total === 0 ? profile : profile + (sum / total - profile) * pull * held;
  };
  /** One steps way with its climb worked out: treads rise a block each from the connection's ground to the door. */
  interface Flight {
    readonly approach: GroundApproach;
    /** The unnoised, levelled ground at the road connection, in metres on the half-metre grid. */
    readonly connection: number;
    readonly climb: number;
  }
  const projection = (
    approach: GroundApproach,
    xm: number,
    zm: number,
  ): { readonly flight: Flight; readonly fromDoor: number } | undefined => {
    const [ax, az] = approach.from;
    const [bx, bz] = approach.to;
    const length2 = (bx - ax) ** 2 + (bz - az) ** 2;
    const t = Math.max(0, Math.min(1, ((xm - ax) * (bx - ax) + (zm - az) * (bz - az)) / length2));
    const distance = Math.hypot(xm - (ax + t * (bx - ax)), zm - (az + t * (bz - az)));
    return distance <= approach.width / 2
      ? { flight: flightOf(approach), fromDoor: (1 - t) * Math.sqrt(length2) }
      : undefined;
  };
  const flights = new Map<GroundApproach, Flight>();
  const flightOf = (approach: GroundApproach): Flight => {
    let flight = flights.get(approach);
    if (!flight) {
      const [xm, zm] = approach.from;
      const ground = levelled(shaped.height(approach.from, layout.ground), xm, zm, heldWeight(xm, zm));
      const connection = Math.round(ground * 2) / 2;
      flight = { approach, connection, climb: approach.floor - connection };
      flights.set(approach, flight);
    }
    return flight;
  };
  const stepsAt = (xm: number, zm: number): { readonly flight: Flight; readonly fromDoor: number } | undefined => {
    for (const approach of data.approaches) {
      const stepped = projection(approach, xm, zm);
      if (stepped && stepped.flight.climb >= s) {
        return stepped;
      }
    }
    return undefined;
  };
  const height = (x: number, z: number, natural: number): number => {
    const xm = (x + 0.5) * s;
    const zm = (z + 0.5) * s;
    const steps = stepsAt(xm, zm);
    if (steps) {
      // The doorstep is the door's own ground; each half-metre of run away from it drops one block, clamped at the
      // connection, and no noise moves a tread.
      const metres = Math.max(
        steps.flight.connection,
        steps.flight.approach.floor - s * Math.floor(steps.fromDoor / s),
      );
      return catalogue ? catalogueHeight(catalogue, x, z, Math.round(metres / s)) : Math.round(metres / s);
    }
    const held = heldWeight(xm, zm);
    const profile = levelled(shaped.height([xm, zm], natural * s), xm, zm, held);
    const noise = simplexNoise2(seed + 0x51_7e, xm / topography.wavelengthMetres, zm / topography.wavelengthMetres);
    const weight = Math.min(held, ways.leastWeight(xm, zm, shoulderWeight));
    const ground = Math.round((profile + noise * topography.amplitudeMetres * weight) / s);
    return catalogue ? catalogueHeight(catalogue, x, z, ground) : ground;
  };
  const trackAt = (x: number, z: number): AuthoredGroundData['tracks'][number] | undefined =>
    tracks[ways.firstWithin((x + 0.5) * s, (z + 0.5) * s, 0, tracks.length)];
  // Plain comparisons: these run for every column the terrain builds.
  const pavingAt = (x: number, z: number): AuthoredGroundData['paving'][number] | undefined => {
    const [xm, zm] = [(x + 0.5) * s, (z + 0.5) * s];
    for (const paving of data.paving) {
      const { x0, z0, x1, z1 } = paving.rect;
      if (xm >= x0 && xm < x1 && zm >= z0 && zm < z1) {
        return paving;
      }
    }
    return undefined;
  };
  /** Whether a track's surface or paving, widened by `margin` metres, reaches a point in metres. */
  const nearSurfaced = (xm: number, zm: number, margin: number): boolean =>
    ways.firstWithin(xm, zm, margin, tracks.length) >= 0 ||
    data.paving.some(
      ({ rect }) =>
        xm >= rect.x0 - margin && xm <= rect.x1 + margin && zm >= rect.z0 - margin && zm <= rect.z1 + margin,
    );
  const stepTop = (x: number, z: number): number | undefined =>
    stepsAt((x + 0.5) * s, (z + 0.5) * s)?.flight.approach.surface;
  const { water, sandy } = siteWater(layout, s, height);
  return {
    data,
    height,
    /** The relief's own height in metres at a point in metres, before lots, ways and noise shape it. */
    profile: shaped.profile,
    onPlot: shaped.onPlot,
    ...(water && { water }),
    sandy,
    trackAt,
    pavingAt,
    nearSurfaced,
    stepTop,
  };
}

export function createAuthoredTerrain(data: {
  readonly ground: ReturnType<typeof createAuthoredGround>;
  readonly catalogue: CatalogueFloor | undefined;
  readonly trees: readonly TreePlacement[];
  readonly knobs: readonly Placed<string>[];
  readonly litter: number;
  readonly sand: number;
  readonly placements: readonly TerrainPlacement[];
}) {
  const { ground, catalogue, trees, knobs, litter, sand, placements } = data;
  const index = new TreeIndex(trees);
  const knobIndex = new TreeIndex(knobs);
  const surface: Surface = {
    height: ground.height,
    ...(ground.water && { water: ground.water }),
    top: (x, z) => {
      const floor = catalogue && catalogueTop(catalogue, x, z);
      if (floor !== undefined) {
        return floor;
      }
      if (ground.sandy(x, z)) {
        return sand;
      }
      const step = ground.stepTop(x, z);
      if (step !== undefined) {
        return step;
      }
      const track = ground.trackAt(x, z);
      if (track) {
        return track.surface;
      }
      const paving = ground.pavingAt(x, z);
      if (paving) {
        return paving.surface;
      }
      return leafLitterAt(index.at(x, z), x, z) ? litter : undefined;
    },
  };
  return {
    surface,
    treesInColumn: (cx: number, cz: number) => index.inColumn(cx, cz),
    stamp: (chunk: Chunk): void => {
      stampTrees(chunk, index.inColumn(chunk.cx, chunk.cz));
      stampTrees(chunk, knobIndex.inColumn(chunk.cx, chunk.cz));
      for (const placement of placements) {
        stampPlacement(chunk, placement);
      }
    },
  };
}

/** Room for many chunk columns' shore scans, so clearing only repeats work, never inside one column. */
const WET_CACHE_COLUMNS = 64 * CHUNK * CHUNK;

const siteWater = (
  layout: Pick<SiteLayoutDef, 'ground' | 'water'>,
  s: number,
  height: (x: number, z: number, natural: number) => number,
): { water?: Surface['water']; sandy: (x: number, z: number) => boolean } => {
  const rows = (layout.water ?? []).map((row) => {
    const xs = row.polygon.map(([x]) => x);
    const zs = row.polygon.map(([, z]) => z);
    const { shore } = row;
    const reach = {
      x0: Math.min(...xs) - shore,
      x1: Math.max(...xs) + shore,
      z0: Math.min(...zs) - shore,
      z1: Math.max(...zs) + shore,
    };
    return { ...row, reach };
  });
  if (rows.length === 0) {
    return { sandy: () => false };
  }
  // Overlapping bodies fill to the highest level.
  const levelAt = (x: number, z: number): number | undefined => {
    const at: LayoutPoint = [(x + 0.5) * s, (z + 0.5) * s];
    let level: number | undefined;
    for (const { level: rowLevel, polygon } of rows) {
      if ((level === undefined || rowLevel > level) && inPolygon(at, polygon)) {
        level = rowLevel;
      }
    }
    return level;
  };
  const reaches = ({ reach }: (typeof rows)[number], x: number, z: number): boolean => {
    const [xm, zm] = [(x + 0.5) * s, (z + 0.5) * s];
    return xm >= reach.x0 && xm <= reach.x1 && zm >= reach.z0 && zm <= reach.z1;
  };
  // Inside the site bounds `natural` has no weight, and validation keeps water polygons inside them.
  // The shore scan asks each column's neighbours, so answers are cached; the cache is cleared when
  // full because a lake's area has no bound, while the columns being generated at once are few.
  const wetColumns = new Map<string, boolean>();
  const wet = (x: number, z: number): boolean => {
    const key = `${x},${z}`;
    let value = wetColumns.get(key);
    if (value === undefined) {
      const level = levelAt(x, z);
      value = level !== undefined && height(x, z, layout.ground / s) + 1 < level / s;
      if (wetColumns.size >= WET_CACHE_COLUMNS) {
        wetColumns.clear();
      }
      wetColumns.set(key, value);
    }
    return value;
  };
  const onShore = (row: (typeof rows)[number], x: number, z: number): boolean => {
    if (!reaches(row, x, z)) {
      return false;
    }
    const cells = Math.floor(row.shore / s);
    for (let dz = -cells; dz <= cells; dz++) {
      for (let dx = -cells; dx <= cells; dx++) {
        if (Math.hypot(dx, dz) * s <= row.shore && wet(x + dx, z + dz)) {
          return true;
        }
      }
    }
    return false;
  };
  return {
    water: (x, z) => {
      const level = levelAt(x, z);
      return level === undefined ? undefined : level / s;
    },
    // A grass lake bed reads as a hole in a lawn, so the bed and a shore ring around the actual water are sand.
    sandy: (x, z) => rows.some((row) => reaches(row, x, z)) && (wet(x, z) || rows.some((row) => onShore(row, x, z))),
  };
};
export interface CatalogueFloor {
  readonly rect: Rect;
  readonly floor: number;
  readonly blend: number;
  readonly floorBlock: number;
}

export function catalogueHeight(data: CatalogueFloor, x: number, z: number, natural: number): number {
  const distance = floorDistance(data.rect, x, z);
  if (distance >= data.blend) {
    return natural;
  }
  return Math.round(natural + smoothstep(1 - distance / data.blend) * (data.floor - natural));
}

export function catalogueTop(data: CatalogueFloor, x: number, z: number): number | undefined {
  return floorDistance(data.rect, x, z) === 0 ? data.floorBlock : undefined;
}
