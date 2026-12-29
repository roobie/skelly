// Content-side acceptance of an authored layout; shape/units are checked by schema.ts.
import type { ModelBox } from '@skelly/thing-core/schema';
import {
  blocks,
  buildingFootprint,
  buildingSource,
  layoutBuildingSite,
  parkedLotKey,
  parkedLots,
  placementOf,
} from './authoredPlacement.ts';
import { groundIndex, LOT_APRON_M, LOT_REACH_M, lotHeight, lotOf, surfaceFoundation } from './authoredTerrain.mjs';
import { isFullCube } from './blockShape.ts';
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { startingHordeStance } from './hordeSpread.ts';
import { placementLootIssues } from './placementLoot.ts';
import { WORLD_BOTTOM_M, WORLD_TOP_M } from './scale.ts';
import type { LayoutVehicle, SiteLayoutDef } from './schema.ts';
import { HORDE_MEMBERS, TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { loadedCatalogue, slotPlacement, slotProps } from './showroom.ts';
import { grow, type Rect, rectContains, rectDistance, rectsOverlap } from './site.ts';
import {
  actorBodyDimensions,
  footprintReach,
  humanBodyDimensions,
  type SpawnBody,
  spawnFootprint,
  spawnOverlappingSolidBlock,
} from './spawnClearance.ts';
import type { BlockBox } from './structure.ts';
import {
  type CompiledTemplate,
  cellsOf,
  compiledLockIds,
  type Placement,
  placedBlockAt,
  placedPieces,
  placedSpawns,
  placedVehicles,
  placementBounds,
  templateResolves,
} from './templates.ts';
import { parkedBoxes, parkedOutline } from './vehicleProjection.ts';

export type LayoutPoint = readonly [number, number];
const insideLayout = (bounds: Rect, [x, z]: LayoutPoint, inset = 0): boolean =>
  x >= bounds.x0 + inset && z >= bounds.z0 + inset && x <= bounds.x1 - inset && z <= bounds.z1 - inset;

/** How far, in metres, a head-on end's last run may stray along the edge it meets. */
const HEAD_ON_TOLERANCE = 1e-6;

/**
 * Whether a track's point is an end where the road leaves the land: it lies on a side of the bounds, a half-width
 * clear of the sides across it, and its last run leaves straight inward. The road then keeps its full width on the
 * land up to the edge, and only its end's rounded cap lies past it, off the land; a slanted end would cut its width
 * across the edge. Every other point keeps its half-width inside the bounds.
 */
const endsHeadOn = (
  bounds: Rect,
  { points, width }: { points: readonly LayoutPoint[]; width: number },
  index: number,
): boolean => {
  const last = points.length - 1;
  if (points.length < 2 || (index !== 0 && index !== last)) {
    return false;
  }
  const [x, z] = points[index]!;
  const [nx, nz] = points[index === 0 ? 1 : last - 1]!;
  const half = width / 2;
  const acrossX = z >= bounds.z0 + half && z <= bounds.z1 - half && Math.abs(nz - z) <= HEAD_ON_TOLERANCE;
  const acrossZ = x >= bounds.x0 + half && x <= bounds.x1 - half && Math.abs(nx - x) <= HEAD_ON_TOLERANCE;
  return (
    (acrossX && ((x === bounds.x0 && nx > x) || (x === bounds.x1 && nx < x))) ||
    (acrossZ && ((z === bounds.z0 && nz > z) || (z === bounds.z1 && nz < z)))
  );
};

/** Maximum intentional levelling of the raw profile at any half-metre footprint cell. */
export const FOUNDATION_TOLERANCE = 1;
/** A site's raw terrain profile in metres, before lots level it. */
export type GroundProfile = (x: number, z: number) => number;
/** The columns a foundation is levelled over: each half-metre cell of the rectangle, by its centre. */
function* foundationCells(rect: Rect): Generator<LayoutPoint> {
  for (let z = rect.z0 + 0.25; z < rect.z1; z += 0.5) {
    for (let x = rect.x0 + 0.25; x < rect.x1; x += 0.5) {
      yield [x, z];
    }
  }
}

/**
 * Whether a floor levels a rectangle within the tolerance at every cell. Layout validation and the composer share this
 * one test, so a composed building can never fail the validation of the layout it is composed into.
 */
export const foundationFits = (profile: GroundProfile, floor: number, rect: Rect): boolean => {
  for (const [x, z] of foundationCells(rect)) {
    if (Math.abs(floor - profile(x, z)) > FOUNDATION_TOLERANCE) {
      return false;
    }
  }
  return true;
};

/**
 * The half-metre floor that levels every rectangle with the least cut or fill, or none when no floor fits them all.
 * Midway between the lowest and highest cell, a floor fits exactly when `foundationFits` holds for each rectangle; the
 * scan stops once the spread is wider than any floor could level.
 */
export const levelledFloor = (profile: GroundProfile, rects: readonly Rect[]): number | undefined => {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    for (const [x, z] of foundationCells(rect)) {
      const height = profile(x, z);
      low = Math.min(low, height);
      high = Math.max(high, height);
      if (high - low > 2 * FOUNDATION_TOLERANCE) {
        return undefined;
      }
    }
  }
  const floor = Math.round(low + high) / 2;
  return floor - low <= FOUNDATION_TOLERANCE && high - floor <= FOUNDATION_TOLERANCE ? floor : undefined;
};

/** The level ground a building, transition or parked vehicle holds. */
export type GroundLot = ReturnType<typeof lotOf>;

/** The most a walker climbs between neighbouring half-metre columns: one block. */
const WALK_STEP_METRES = TEMPLATE_BLOCK_SIZE;

/**
 * Whether the ground a lot shapes stays a walk: across its reach, and from it to the columns just past, no column stands
 * more than a block above its neighbour. Noise keeps off a lot's reach (see `authoredTerrainEvaluator.ts`,
 * `createAuthoredGround`), so this levelled ground is the ground built there, and a rise of at most a block between
 * centres rounds to at most a block. The lots given are every lot of the site near this one, itself included.
 */
export const walkableAround = (profile: GroundProfile, lots: readonly GroundLot[], rect: Rect): boolean => {
  // Snapped out to whole columns, since a parked vehicle's outline need not lie on the column grid.
  const around = grow(rect, LOT_REACH_M + WALK_STEP_METRES);
  const snap = (value: number, round: (value: number) => number) => round(value / WALK_STEP_METRES) * WALK_STEP_METRES;
  const reach = {
    x0: snap(around.x0, Math.floor),
    z0: snap(around.z0, Math.floor),
    x1: snap(around.x1, Math.ceil),
    z1: snap(around.z1, Math.ceil),
  };
  const near = lots.filter((lot) => rectsOverlap(grow(lot.rect, LOT_REACH_M + WALK_STEP_METRES), reach));
  const columns = Math.round((reach.x1 - reach.x0) / WALK_STEP_METRES);
  const rows = Math.round((reach.z1 - reach.z0) / WALK_STEP_METRES);
  const heights = new Float64Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = reach.x0 + (column + 0.5) * WALK_STEP_METRES;
      const z = reach.z0 + (row + 0.5) * WALK_STEP_METRES;
      const ground = profile(x, z);
      const height = lotHeight(ground, near, [x, z]) ?? ground;
      const at = row * columns + column;
      heights[at] = height;
      const west = column > 0 ? heights[at - 1]! : height;
      const north = row > 0 ? heights[at - columns]! : height;
      if (Math.abs(height - west) > WALK_STEP_METRES || Math.abs(height - north) > WALK_STEP_METRES) {
        return false;
      }
    }
  }
  return true;
};

/** A slot row that names unknown furniture, outgrows its capacity or leaves the deck is reported, not placed. */
const showroomIssues = (
  layout: SiteLayoutDef,
  registry: Registry,
  solidAt: (x: number, y: number, z: number) => boolean,
): [string, string][] => {
  const showroom = layout.showroom!;
  const issues: [string, string][] = [];
  const { catalogue } = showroom;
  if (catalogue) {
    if (!registry.blockIds.has(catalogue.floor)) {
      issues.push(['.showroom.catalogue.floor', `no block "${catalogue.floor}"`]);
    }
    if (showroom.focusDistance >= catalogue.spacing) {
      issues.push(['.showroom.focusDistance', 'must be less than the catalogue spacing, so focus stands in an aisle']);
    }
  }
  if (showroom.slots.length > showroom.capacity) {
    issues.push(['.showroom.slots', `holds ${showroom.slots.length} slots; capacity is ${showroom.capacity}`]);
  }
  showroom.slots.forEach(({ furniture }, i) => {
    if (!registry.furniture.has(furniture)) {
      issues.push([`.showroom.slots[${i}].furniture`, `no furniture "${furniture}"`]);
    }
  });
  if (issues.length > 0) {
    return issues;
  }
  // An unknown row id is the row's own issue; the floor is measured once the rows resolve.
  const rowsResolve = [...registry.catalogueRows.values()].every(({ furniture }) =>
    furniture.every((id) => registry.furniture.has(id)),
  );
  const shown = catalogue && rowsResolve ? loadedCatalogue(registry, catalogue) : undefined;
  if (shown) {
    // Streaming whole columns, the startup ring can reach one column past its radius.
    const ready = claimed(registry.graphics, 'graphics')?.readyRadiusM;
    const [px, , pz] = layout.player.position;
    const distance = rectDistance(
      shown.rect,
      Math.floor(px / TEMPLATE_BLOCK_SIZE),
      Math.floor(pz / TEMPLATE_BLOCK_SIZE),
    );
    if (ready !== undefined && distance * TEMPLATE_BLOCK_SIZE <= ready + CHUNK * TEMPLATE_BLOCK_SIZE) {
      issues.push(['.showroom.catalogue.position', 'must lie beyond the startup ring, so it cannot delay the start']);
    }
  }
  const placement = slotPlacement(registry, layout);
  if (placement) {
    issues.push(
      ...placementLootIssues({ registry, context: layout.lootContext }, placement.template, [], '.showroom.slots'),
    );
  }
  slotProps(registry, showroom).forEach(({ pos, size }, i) => {
    const cells = [...cellsOf(size)].map(([dx, dy, dz]): Vec3 => [pos[0] + dx, pos[1] + dy, pos[2] + dz]);
    const blocked = cells.some((cell) => solidAt(...cell));
    const unsupported = cells.some(([x, y, z]) => y === pos[1] && !solidAt(x, y - 1, z));
    if (blocked || unsupported) {
      issues.push([`.showroom.slots[${i}]`, 'must stand clear on a solid deck']);
    }
  });
  return issues;
};

/**
 * Whether a building's id names exactly one template or assembly, and its style one the source can take. Composed-site
 * asks name their building the same way, so both report through this.
 */
export const buildingIdentityIssues = (
  registry: Registry,
  { template: id, style }: Pick<SiteLayoutDef['buildings'][number], 'template' | 'style'>,
  path: string,
): [string, string][] => {
  if (registry.templates.has(id) && registry.mapAssemblies.has(id)) {
    return [[`${path}.template`, `ambiguous template and assembly "${id}"`]];
  }
  const source = buildingSource(registry, { template: id });
  if (!source) {
    return [[`${path}.template`, `no template or assembly "${id}"`]];
  }
  if (style === undefined) {
    return [];
  }
  if (source.kind === 'template') {
    return [[`${path}.style`, `style "${style}" needs an assembly, not template "${id}"`]];
  }
  return registry.mapStyles.has(style) ? [] : [[`${path}.style`, `no style "${style}"`]];
};

/** A building names one template or assembly; an assembly owns its floors and resolves its furniture per seed. */
const buildingSourceIssues = (
  registry: Registry,
  building: SiteLayoutDef['buildings'][number],
  path: string,
): [string, string][] => {
  const { template: id, storeys } = building;
  const issues = buildingIdentityIssues(registry, building, path);
  const source = buildingSource(registry, building);
  if (!source) {
    return issues;
  }
  if (source.kind === 'template') {
    if (source.definition.access && (storeys ?? 1) !== 1) {
      issues.push([`${path}.storeys`, 'explicit storeys cannot be stress-test stacked']);
    }
    return issues;
  }
  if (storeys !== undefined) {
    issues.push([`${path}.storeys`, `assembly "${id}" owns its floors; storeys cannot stack it`]);
  }
  if (building.fixedLoot !== undefined) {
    issues.push([`${path}.fixedLoot`, `assembly "${id}" resolves its furniture per seed; fixed loot needs a template`]);
  }
  return issues;
};

/**
 * A building's placement without a world seed, or why it cannot compile. The map kit check reports an assembly's own
 * fault; this records that the building cannot stand.
 */
const validationPlacement = (registry: Registry, layout: SiteLayoutDef, index: number): Placement | string => {
  try {
    return placementOf(registry, layout.buildings[index]!, layout.lootContext, layoutBuildingSite(0, layout, index));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/** The level ground the layout's buildings and parked vehicles hold, as the site shapes it. */
const groundLots = (
  registry: Registry,
  layout: SiteLayoutDef,
  footprints: readonly { rect: Rect; index: number }[],
): GroundLot[] => [
  ...footprints.map(({ rect, index }) => lotOf(layout.buildings[index]!, rect)),
  ...parkedLots(
    registry,
    layout.vehicles ?? [],
    footprints.map(({ rect }) => rect),
  ),
];

type Issue = [path: string, message: string];

interface ClearanceSpace {
  readonly registry: Registry;
  readonly layout: SiteLayoutDef;
  readonly profile: GroundProfile;
  readonly footprints: readonly { rect: Rect; index: number }[];
  /** The lot-levelled ground's height in metres. */
  readonly groundAt: GroundProfile;
  readonly placements: readonly Placement[];
  readonly solidAt: (x: number, y: number, z: number) => boolean;
  /** Reports a position that does not stand on the ground or a solid floor. */
  readonly supported: (position: Vec3, path: string, what: string) => void;
}

/** Room the collision boxes leave the surface they rest on, so wheels on a floor do not count as in it. */
const RESTING_SLACK_M = 0.05;

/** The first solid cell a parked vehicle's collision boxes cut, if any. */
export const solidCellOf = (boxes: readonly ModelBox[], solidAt: ClearanceSpace['solidAt']): Vec3 | undefined => {
  const cells = (min: number, max: number) => {
    const span: number[] = [];
    for (let cell = Math.floor((min + RESTING_SLACK_M) * 2); cell <= Math.floor((max - RESTING_SLACK_M) * 2); cell++) {
      span.push(cell);
    }
    return span;
  };
  for (const { min, max } of boxes) {
    for (const x of cells(min[0], max[0])) {
      for (const y of cells(min[1], max[1])) {
        for (const z of cells(min[2], max[2])) {
          if (solidAt(x, y, z)) {
            return [x, y, z];
          }
        }
      }
    }
  }
  return undefined;
};

/** From a lowest to a highest point, in metres. */
type Span = readonly [low: number, high: number];

const spansMeet = ([low, high]: Span, [from, to]: Span): boolean => low < to && from < high;

const parkedSpan = (registry: Registry, vehicle: LayoutVehicle): Span => {
  const boxes = parkedBoxes(registry, vehicle);
  return [Math.min(...boxes.map(({ min }) => min[1])), Math.max(...boxes.map(({ max }) => max[1]))];
};

/** How tall the actor type stands; an unknown type, which has its own issue, is taken to be a person. */
const bodyHeight = (type: SpawnBody | undefined): number =>
  (type ? actorBodyDimensions(type, 1) : humanBodyDimensions(1)).height;

/** A body that stands somewhere as the site starts: what an issue calls it, and its feet in metres. */
export interface Spawned {
  readonly label: string;
  readonly type: SpawnBody | undefined;
  readonly feet: Readonly<Vec3>;
}

/** The room a body takes where it stands, in metres; a turned one is given its reach, whichever way it faces. */
export const spawnedBox = ({ type, feet: [x, y, z] }: Pick<Spawned, 'type' | 'feet'>): ModelBox => {
  const footprint = type
    ? spawnFootprint(type, 1, x, z)
    : { x, z, halfWidth: humanBodyDimensions(1).halfWidth, halfDepth: humanBodyDimensions(1).halfWidth, turned: false };
  const reach = footprint.turned ? footprintReach(footprint) : undefined;
  const halfWidth = reach ?? footprint.halfWidth;
  const halfDepth = reach ?? footprint.halfDepth;
  return { min: [x - halfWidth, y, z - halfDepth], max: [x + halfWidth, y + bodyHeight(type), z + halfDepth] };
};

/** A parked vehicle to prove clear:what an issue about another calls it, and where its own are reported. */
export interface Parking {
  readonly vehicle: LayoutVehicle;
  readonly name: string;
  readonly path: string;
}

/** What of a site a parked vehicle must stand clear of. */
export interface ClearOf {
  readonly inside: (outline: Rect) => boolean;
  readonly solidAt: (x: number, y: number, z: number) => boolean;
  readonly spawns: readonly Spawned[];
}

/**
 * Whether each parked vehicle stands inside the site and off every solid cell, the spawns and the other vehicles.
 * `more` adds what one kind of site alone asks of a vehicle that has an outline.
 */
export const parkedClearanceIssues = <T extends Parking>(
  registry: Registry,
  vehicles: readonly T[],
  { inside, solidAt, spawns }: ClearOf,
  more: (entry: T, outline: Rect) => [path: string, message: string][],
): [path: string, message: string][] => {
  const parked = vehicles.map((entry) => {
    // A blueprint content lacks has no outline, and its own issue names it.
    const known = registry.vehicleBlueprints.has(entry.vehicle.blueprint);
    return {
      entry,
      outline: known ? parkedOutline(registry, entry.vehicle) : undefined,
      span: known ? parkedSpan(registry, entry.vehicle) : undefined,
    };
  });
  const bodies = spawns.map(({ label, type, feet: [x, y, z] }) => ({
    label,
    at: [x, z] as const,
    span: [y, y + bodyHeight(type)] as const,
  }));
  return parked.flatMap(({ entry, outline, span }, i) => {
    if (!(outline && span)) {
      return [];
    }
    const { vehicle, path } = entry;
    const own = more(entry, outline);
    const solid = solidCellOf(parkedBoxes(registry, vehicle), solidAt);
    return [
      ...(inside(outline) ? [] : [[`${path}.position`, 'outside site bounds'] as Issue]),
      ...parked
        .slice(0, i)
        .flatMap(({ entry: other, outline: there, span: heights }): Issue[] =>
          there && heights && rectsOverlap(there, outline) && spansMeet(heights, span)
            ? [[path, `overlaps ${other.name}`]]
            : [],
        ),
      ...bodies
        .filter(
          ({ at: [x, z], span: body }) =>
            x > outline.x0 && x < outline.x1 && z > outline.z0 && z < outline.z1 && spansMeet(body, span),
        )
        .map(({ label }): Issue => [path, `stands on ${label}`]),
      ...(solid ? [[`${path}.position`, `collision overlaps solid cell [${solid.join(',')}]`] as Issue] : []),
      ...own,
    ];
  });
};

/**
 * A layout's vehicles stand clear, and one on its own lot within the levelling a building's foundation may take. A
 * vehicle sunk in a wall or parked on a spawn is otherwise noticed only by eye. A parked vehicle stands rigid where it
 * is placed, so one nosed into a building rests on the building's floor and on its own lot at once, and the two must be
 * level.
 */
const vehicleClearanceIssues = ({
  registry,
  layout,
  profile,
  groundAt,
  footprints,
  placements,
  solidAt,
  supported,
}: ClearanceSpace): Issue[] => {
  const s = TEMPLATE_BLOCK_SIZE;
  const hordeType = (type: string | undefined) =>
    type === undefined ? claimed(registry.actors, 'settlementHorde') : registry.actors.get(type);
  const spawns: Spawned[] = [
    { label: 'the player spawn', type: undefined, feet: layout.player.position },
    ...layout.actors.map(({ type, position }, i) => ({
      label: `actors[${i}]`,
      type: registry.actors.get(type),
      feet: position,
    })),
    // The draw of a horde's size needs a world's seed, so the largest stands: a smaller one takes its first places.
    ...(layout.hordes ?? []).flatMap(({ type, position, members = HORDE_MEMBERS }, i) =>
      startingHordeStance(
        hordeType(type),
        { pos: position.map((value) => value / s) as Vec3, members: members[1]! },
        { blockSize: s, groundAt },
      ).map((pos, member) => ({
        label: `member ${member} of hordes[${i}]`,
        type: hordeType(type),
        feet: pos.map((value) => value * s) as Vec3,
      })),
    ),
    ...placements.flatMap(placedSpawns).map(({ actor, pos }) => ({
      label: `a template spawn at [${pos.join(',')}]`,
      type: registry.actors.get(actor),
      feet: [(pos[0] + 0.5) * s, pos[1] * s, (pos[2] + 0.5) * s] as Vec3,
    })),
  ];
  // A template's vehicle stands on its template's floor, so it holds no lot of its own.
  const parked = [
    ...(layout.vehicles ?? []).map((vehicle, i) => ({
      vehicle,
      name: `vehicles[${i}]`,
      path: `.vehicles[${i}]`,
      ownLot: true,
    })),
    ...placements.flatMap(placedVehicles).map((vehicle) => ({
      vehicle,
      name: `the template vehicle ${vehicle.placementKey}`,
      path: `.buildings.vehicle[${vehicle.placementKey}]`,
      ownLot: false,
    })),
  ];
  const lotIssues = (vehicle: LayoutVehicle, outline: Rect, path: string): Issue[] => {
    const floor = vehicle.position[1] - s;
    const under = footprints.filter(({ rect }) => rectsOverlap(rect, outline));
    const housed = under.some(({ rect }) => rectContains(rect, outline));
    const unlevel = housed ? [] : under.filter(({ index }) => surfaceFoundation(layout.buildings[index]!) !== floor);
    return [
      ...unlevel.map(
        ({ index }): Issue => [
          `${path}.position`,
          `straddles the edge of buildings[${index}] off the level of its lot`,
        ],
      ),
      ...(housed || foundationFits(profile, floor, outline)
        ? []
        : [[`${path}.position`, `foundation cut or fill exceeds ${FOUNDATION_TOLERANCE} m`] as Issue]),
    ];
  };
  return parkedClearanceIssues(
    registry,
    parked,
    {
      inside: ({ x0, z0, x1, z1 }) => insideLayout(layout.bounds, [x0, z0]) && insideLayout(layout.bounds, [x1, z1]),
      solidAt,
      spawns,
    },
    ({ vehicle, path, ownLot }, outline) => {
      supported(vehicle.position, `${path}.position`, 'vehicle');
      return ownLot ? lotIssues(vehicle, outline, path) : [];
    },
  );
};

/** Why a block cannot pave: paving replaces the land's top block, so it must be ground. */
export const pavingSurfaceProblem = (registry: Registry, surface: string): string | undefined => {
  const index = registry.blockIds.get(surface);
  if (index === undefined) {
    return `no block "${surface}"`;
  }
  return isFullCube(registry.blocks[index]!) ? undefined : `block "${surface}" is not ground: paving takes a full cube`;
};

/** How many blocks a square of the solid index is across: a site's walls are asked for near one part at a time. */
const WALL_BUCKET = 16;

interface Walls {
  readonly placements: Placement[];
  readonly boxes: { readonly min: Vec3; readonly max: Vec3 }[];
}

/** Whether a cell is in a wall or a solid fixture of these placements, as they were planned, or in a solid structure. */
export const placementSolidAt = (
  registry: Registry,
  placements: readonly Placement[],
  structures: readonly BlockBox[] = [],
) => {
  const buckets = new Map<string, Walls>();
  const filed = (min: Vec3, max: Vec3, file: (walls: Walls) => void): void => {
    for (let x = Math.floor(min[0] / WALL_BUCKET); x * WALL_BUCKET < max[0]; x++) {
      for (let z = Math.floor(min[2] / WALL_BUCKET); z * WALL_BUCKET < max[2]; z++) {
        const key = `${x},${z}`;
        const walls = buckets.get(key) ?? { placements: [], boxes: [] };
        buckets.set(key, walls);
        file(walls);
      }
    }
  };
  for (const placement of placements) {
    const { min, max } = placementBounds(placement);
    filed(min, max, (walls) => walls.placements.push(placement));
  }
  const fixtures = placements
    .flatMap(placedPieces)
    .filter((piece) => {
      const furniture = registry.furniture.get(piece.furniture);
      return furniture && furniture.solid !== false;
    })
    .map(({ pos, size }) => ({ min: pos, max: pos.map((value, axis) => value + size[axis]!) as Vec3 }));
  for (const box of [...fixtures, ...structures.filter(({ block }) => registry.blocks[block]?.solid)]) {
    filed(box.min, box.max, (walls) => walls.boxes.push(box));
  }
  return (x: number, y: number, z: number): boolean => {
    const walls = buckets.get(`${Math.floor(x / WALL_BUCKET)},${Math.floor(z / WALL_BUCKET)}`);
    return (
      walls !== undefined &&
      (walls.placements.some((placement) => {
        const block = placedBlockAt(placement, [x, y, z]);
        return block !== undefined && registry.blocks[block]?.solid === true;
      }) ||
        walls.boxes.some(
          ({ min, max }) => x >= min[0] && x < max[0] && y >= min[1] && y < max[1] && z >= min[2] && z < max[2],
        ))
    );
  };
};

/**
 * What is wrong with a layout. `drawn` is its buildings as a world seed placed them, in the layout's order; without it
 * each is judged as seed zero places it, so a slot's other choices go unjudged.
 */
export const authoredLayoutIssues = (
  layout: SiteLayoutDef,
  registry: Registry,
  drawn?: readonly Placement[],
): [string, string][] => {
  const issues: [string, string][] = [];
  if (['city', 'forest'].includes(layout.id)) {
    issues.push(['.id', 'reserved built-in site id']);
  }
  const check = (p: LayoutPoint, path: string, inset = 0) => {
    if (!insideLayout(layout.bounds, p, inset)) {
      issues.push([path, 'outside site bounds']);
    }
  };
  const checkSpawn = ([x, z]: LayoutPoint, path: string) => {
    if (!insideLayout(layout.bounds, [x, z]) || x === layout.bounds.x1 || z === layout.bounds.z1) {
      issues.push([path, 'outside site bounds']);
    }
  };
  const footprints: { rect: Rect; index: number }[] = [];
  const placements: Placement[] = [];
  const locks = new Set<string>();
  const { profile } = groundIndex(layout, [], CHUNK * TEMPLATE_BLOCK_SIZE);
  const checkLocks = (template: CompiledTemplate, i: number) => {
    for (const id of compiledLockIds(registry, template)) {
      if (locks.has(id)) {
        issues.push([`.buildings[${i}]`, `lock "${id}" is used more than once in this site`]);
      }
      locks.add(id);
    }
  };
  const checkFootprint = (rect: Rect, i: number) => {
    check([rect.x0, rect.z0], `.buildings[${i}].position`);
    check([rect.x1, rect.z1], `.buildings[${i}].position`);
    for (const prior of footprints) {
      if (rectsOverlap(prior.rect, rect)) {
        issues.push([`.buildings[${i}]`, `overlaps buildings[${prior.index}]`]);
      }
    }
    footprints.push({ rect, index: i });
  };
  layout.buildings.forEach((building, i) => {
    const sourceIssues = buildingSourceIssues(registry, building, `.buildings[${i}]`);
    const source = buildingSource(registry, building);
    if (!source || sourceIssues.length > 0) {
      issues.push(...sourceIssues);
      return;
    }
    const rect = buildingFootprint(registry, building);
    checkFootprint(rect, i);
    if (
      insideLayout(layout.bounds, [rect.x0, rect.z0]) &&
      insideLayout(layout.bounds, [rect.x1, rect.z1]) &&
      !foundationFits(profile, surfaceFoundation(building), rect)
    ) {
      issues.push([`.buildings[${i}].position`, `foundation cut or fill exceeds ${FOUNDATION_TOLERANCE} m`]);
    }
    if (source.kind === 'template' && !templateResolves(registry, source.definition)) {
      return; // checkTemplates reports the palette; the placement can't compile without it.
    }
    const placement = drawn?.[i] ?? validationPlacement(registry, layout, i);
    if (typeof placement === 'string') {
      issues.push([`.buildings[${i}].template`, placement]);
      return;
    }
    checkLocks(placement.template, i);
    issues.push(
      ...placementLootIssues(
        { registry, context: placement.lootContext! },
        placement.template,
        building.fixedLoot ?? [],
        `.buildings[${i}].fixedLoot`,
      ),
    );
    if (placement.origin[1] * TEMPLATE_BLOCK_SIZE < WORLD_BOTTOM_M) {
      issues.push([`.buildings[${i}].position`, 'cellar extends below the world floor']);
    }
    placements.push(placement);
  });
  const lots = groundLots(registry, layout, footprints);
  const { standing } = groundIndex(layout, lots, CHUNK * TEMPLATE_BLOCK_SIZE);
  lots.forEach((lot, n) => {
    if (walkableAround(profile, lots, lot.rect)) {
      return;
    }
    const building = footprints[n];
    const path = building
      ? `.buildings[${building.index}].position`
      : `.vehicles[${(layout.vehicles ?? []).findIndex((vehicle) => lot.key === parkedLotKey(vehicle))}].position`;
    issues.push([path, 'its lot leaves ground steeper than a walk, more than a block between neighbouring columns']);
  });
  const solidAt = placementSolidAt(registry, placements);
  const supported = (position: Vec3, path: string, what = 'spawn') => {
    const [x, y, z] = position;
    const below: Vec3 = [Math.floor(x * 2), Math.round(y * 2) - 1, Math.floor(z * 2)];
    let support = standing(x, z);
    let buried = false;
    for (const placement of placements) {
      const block = placedBlockAt(placement, below);
      if (block !== undefined) {
        support = registry.blocks[block]?.solid ? y : Number.NaN;
      }
      const atFeet = placedBlockAt(placement, [below[0], below[1] + 1, below[2]]);
      buried ||= atFeet !== undefined && registry.blocks[atFeet]?.solid === true;
    }
    if (buried || !Number.isFinite(support) || Math.abs(y - support) > 0.001 || !Number.isInteger(y * 2)) {
      issues.push([path, `${what} must stand on a supported surface`]);
    }
  };
  layout.bays?.forEach(({ position }, i) => {
    const path = `.bays[${i}].position`;
    checkSpawn([position[0], position[2]], path);
    supported(position, path);
  });
  if (layout.showroom) {
    issues.push(...showroomIssues(layout, registry, solidAt));
  }
  supported(layout.player.position, '.player.position');
  checkSpawn([layout.player.position[0], layout.player.position[2]], '.player.position');
  const authoredHordes = layout.hordes ?? [];
  const defaultHorde = claimed(registry.actors, 'settlementHorde');
  const checkHordeType = (type: string | undefined, index: number) => {
    const hordeType = type === undefined ? defaultHorde : registry.actors.get(type);
    const path = type === undefined ? '.hordes' : `.hordes[${index}].type`;
    if (!hordeType) {
      issues.push([
        path,
        type === undefined ? 'missing required capability "settlementHorde"' : `no actor type "${type}"`,
      ]);
    } else if (!hordeType.agent) {
      issues.push([path, `horde actor type "${hordeType.id}" needs an agent`]);
    }
    return hordeType;
  };
  const hordeIds = new Set<string>();
  authoredHordes.forEach(({ id, type, position }, i) => {
    const hordeType = checkHordeType(type, i);
    const path = `.hordes[${i}].position`;
    if (hordeIds.has(id)) {
      issues.push([`.hordes[${i}].id`, `horde id "${id}" is used more than once in this site`]);
    }
    hordeIds.add(id);
    checkSpawn([position[0], position[2]], path);
    supported(position, path);
    if (hordeType) {
      const blocked = spawnOverlappingSolidBlock(
        blocks(position),
        actorBodyDimensions(hordeType, TEMPLATE_BLOCK_SIZE),
        solidAt,
      );
      if (blocked) {
        issues.push([path, `spawn body overlaps solid cell [${blocked.join(',')}]`]);
      }
    }
  });
  layout.actors.forEach((spawn, i) => {
    const type = registry.actors.get(spawn.type);
    if (!type) {
      issues.push([`.actors[${i}].type`, `no actor type "${spawn.type}"`]);
    }
    checkSpawn([spawn.position[0], spawn.position[2]], `.actors[${i}].position`);
    supported(spawn.position, `.actors[${i}].position`);
    if (type) {
      const blocked = spawnOverlappingSolidBlock(
        blocks(spawn.position),
        actorBodyDimensions(type, TEMPLATE_BLOCK_SIZE),
        solidAt,
      );
      if (blocked) {
        issues.push([`.actors[${i}].position`, `spawn body overlaps solid cell [${blocked.join(',')}]`]);
      }
    }
  });
  issues.push(
    ...vehicleClearanceIssues({
      registry,
      layout,
      profile,
      groundAt: standing,
      footprints,
      placements,
      solidAt,
      supported,
    }),
  );
  layout.terrain.forEach((feature, i) => {
    const points = feature.kind === 'ridge' || feature.kind === 'valley' ? feature.points : [feature.centre];
    points.forEach((point, j) => {
      check(point, `.terrain[${i}].points[${j}]`);
    });
  });
  layout.woodlands.forEach((wood, i) => {
    wood.polygon.forEach((p, j) => {
      check(p, `.woodlands[${i}].polygon[${j}]`);
    });
  });
  (layout.yards ?? []).forEach((yard, i) => {
    check([yard.x0, yard.z0], `.yards[${i}]`);
    check([yard.x1, yard.z1], `.yards[${i}]`);
  });
  (layout.paving ?? []).forEach(({ rect, surface }, i) => {
    check([rect.x0, rect.z0], `.paving[${i}].rect`);
    check([rect.x1, rect.z1], `.paving[${i}].rect`);
    const problem = pavingSurfaceProblem(registry, surface);
    if (problem) {
      issues.push([`.paving[${i}].surface`, problem]);
    }
  });
  issues.push(...waterIssues(layout, footprints, standing, check));
  layout.tracks.forEach((track, i) => {
    track.points.forEach((p, j) => {
      if (!endsHeadOn(layout.bounds, track, j)) {
        check(p, `.tracks[${i}].points[${j}]`, track.width / 2);
      }
    });
    if (!registry.blockIds.has(track.surface)) {
      issues.push([`.tracks[${i}].surface`, `no block "${track.surface}"`]);
    }
  });
  const beatIds = new Set<string>();
  layout.beats?.forEach(({ id, area }, i) => {
    if (beatIds.has(id)) {
      issues.push([`.beats[${i}].id`, `beat "${id}" is used more than once`]);
    }
    beatIds.add(id);
    check([area.x0, area.z0], `.beats[${i}].area`);
    check([area.x1, area.z1], `.beats[${i}].area`);
  });
  if (layout.practice && !beatIds.has(layout.practice.exitMark)) {
    issues.push(['.practice.exitMark', `no stage mark "${layout.practice.exitMark}"`]);
  }
  return issues;
};

/** Half-metre cell centres of a rectangle in metres. */
function* cellCentres(rect: Rect): Generator<LayoutPoint> {
  for (let z = Math.floor(rect.z0 * 2) / 2 + 0.25; z < rect.z1; z += 0.5) {
    for (let x = Math.floor(rect.x0 * 2) / 2 + 0.25; x < rect.x1; x += 0.5) {
      yield [x, z];
    }
  }
}

/**
 * Every half-metre cell centre of a rectangle, each once, on halving strides: the first pass
 * spans the rectangle and each later one fills between the last. A search for one cell with a
 * property that covers a wide area, like water in a basin, ends in the first few passes instead
 * of costing the rectangle's whole area, so a lake of any size validates in bounded time.
 */
function* coarseToFineCentres(rect: Rect): Generator<LayoutPoint> {
  const x0 = Math.floor(rect.x0 * 2) / 2;
  const z0 = Math.floor(rect.z0 * 2) / 2;
  const columns = Math.ceil((rect.x1 - x0) * 2 - 0.5);
  const rows = Math.ceil((rect.z1 - z0) * 2 - 0.5);
  let stride = 1;
  while (stride < Math.max(columns, rows)) {
    stride *= 2;
  }
  for (let first = true; stride >= 1; stride /= 2, first = false) {
    for (let j = 0; j < rows; j += stride) {
      for (let i = 0; i < columns; i += stride) {
        if (first || i % (2 * stride) !== 0 || j % (2 * stride) !== 0) {
          yield [x0 + i / 2 + 0.25, z0 + j / 2 + 0.25];
        }
      }
    }
  }
}

/**
 * No unintended inundation. Reads the noise-free surface: the authored shape is what the author meant,
 * and near lots, where flooding matters, the topography noise is too weak to move a block.
 */
const waterIssues = (
  layout: SiteLayoutDef,
  footprints: readonly { rect: Rect; index: number }[],
  standing: (x: number, z: number) => number,
  check: (p: LayoutPoint, path: string) => void,
): [string, string][] => {
  const rows = layout.water ?? [];
  if (rows.length === 0) {
    return [];
  }
  const issues: [string, string][] = [];
  rows.forEach((row, i) => {
    row.polygon.forEach((p, j) => {
      check(p, `.water[${i}].polygon[${j}]`);
    });
    if (row.level > WORLD_TOP_M) {
      issues.push([`.water[${i}].level`, 'above the world top']);
    }
    const xs = row.polygon.map(([x]) => x);
    const zs = row.polygon.map(([, z]) => z);
    const extent = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
    let holdsWater = false;
    for (const p of coarseToFineCentres(extent)) {
      if (inPolygon(p, row.polygon) && standing(p[0], p[1]) < row.level) {
        holdsWater = true;
        break;
      }
    }
    if (!holdsWater) {
      issues.push([`.water[${i}]`, 'holds no water: every bed inside the polygon reaches the level']);
    }
  });
  for (const { rect, index } of footprints) {
    if (layout.buildings[index]!.overWater) {
      continue;
    }
    for (const p of cellCentres(grow(rect, LOT_APRON_M))) {
      const bed = standing(p[0], p[1]);
      const flooding = rows.findIndex((row) => inPolygon(p, row.polygon) && bed < row.level);
      if (flooding >= 0) {
        issues.push([`.buildings[${index}]`, `lot is flooded by water[${flooding}]; raise it or set overWater`]);
        break;
      }
    }
  }
  return issues;
};

/** Even-odd polygon fill; woodland edges are deliberately rough in this spike. */
export const inPolygon = ([x, z]: LayoutPoint, polygon: readonly LayoutPoint[]): boolean => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [ax, az] = polygon[i]!;
    const [bx, bz] = polygon[j]!;
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) {
      inside = !inside;
    }
  }
  return inside;
};
