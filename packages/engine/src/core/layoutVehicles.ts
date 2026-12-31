import type { ModelBox } from '@skelly/thing-core/schema';
import { parkedClearanceIssues, placementSolidAt, type Spawned, solidCellOf, spawnedBox } from './authoredLayout.ts';
import { BlockEntities } from './blockEntities.ts';
import type { CitySite } from './citySite.ts';
import { worldOpaque, worldSolid } from './collision.ts';
import { boxColumns, ColumnIndex } from './columnIndex.ts';
import type { Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { startingHordeStance } from './hordeSpread.ts';
import { type FactoryVehicleInputs, type FactoryVehicleSpec, Inventory } from './inventory.ts';
import type { SolidAt } from './raycast.ts';
import type { LayoutVehicle } from './schema.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import type { Site } from './site.ts';
import type { SkyBounds } from './skylight.ts';
import type { TerrainRead } from './terrainRead.ts';
import { VehicleParts } from './vehicleParts.ts';
import { carriedWith } from './vehiclePose.ts';
import { cellsOfBox, vehiclePartBoxesAt, vehiclePartReach, vehiclePartSwing } from './vehicleProjection.ts';
import { restedOrigin } from './vehicleSettling.ts';
import { drawVehicleState } from './vehicleState.ts';

export type { LayoutVehicle } from './schema.ts';

export const layoutVehiclePlacements = (vehicles: readonly LayoutVehicle[], blockSize: number) =>
  vehicles.map(({ position, ...vehicle }) => ({
    ...vehicle,
    origin: position.map((value) => value / blockSize) as Vec3,
  }));

/** A parked vehicle as world setup leaves it: where it rests, and which of the parts its state opens stay shut. */
export interface ResolvedVehicle {
  readonly placement: FactoryVehicleSpec;
  readonly removed: readonly string[] | undefined;
  readonly inputs: FactoryVehicleInputs;
  /** What its fitted parts come packed with. */
  readonly stock?: LayoutVehicle['stock'] | undefined;
}

export interface ResolvedVehicles {
  readonly vehicles: readonly ResolvedVehicle[];
  /** Each build's whole envelope in blocks, so it shades where it stands; a build with no box has none. */
  readonly skyBoxes: readonly SkyBounds[];
}

/** What of a site stands about its parked vehicles. */
export interface ParkingSite {
  readonly blockSize: number;
  /** The world seed, by which each vehicle's state is drawn as the session draws it. */
  readonly seed: number;
  /** Walls and solid furniture, by cell. */
  readonly walls?: SolidAt;
  /** The ground's height in metres. */
  readonly groundAt?: (xm: number, zm: number) => number;
  /** The room of everyone who starts near a box of metres. */
  readonly bodies?: (within: ModelBox) => readonly ModelBox[];
}

/** How far under the floor, in metres, an open part may reach: what rounding and a tyre's give come to. */
const UNDER_GROUND = 0.02;

/**
 * A build of the resolving collection, the cell layer its floor is in, the height in metres it was parked at, and the
 * parts its state would stand open.
 */
interface Parked {
  readonly vehicleId: number;
  readonly floor: number;
  readonly parkedAt: number;
  readonly drawnOpen: readonly string[];
}

/** A box of a part already opened, where it then is. */
interface OpenedBox {
  readonly vehicleId: number;
  readonly box: ModelBox;
}

/**
 * Every build as it stands while the parts are being decided: shut, and beside that the open pose of each part opened so
 * far. Opening one in the collection itself would project its whole build again, which costs a loading frame too much.
 */
interface Standing {
  readonly shut: VehicleParts;
  readonly opened: OpenedBox[];
}

/**
 * Whether the open part, or anything it carries, reaches under the height its build was parked at or under the ground
 * where it is: a built floor is no ground, and the ground may rise past it.
 */
const sinks = (
  boxes: readonly ModelBox[],
  { parkedAt }: Parked,
  { groundAt = () => Number.NEGATIVE_INFINITY }: ParkingSite,
): boolean =>
  boxes.some(({ min, max }) =>
    [
      [min[0], min[2]],
      [min[0], max[2]],
      [max[0], min[2]],
      [max[0], max[2]],
      [(min[0] + max[0]) / 2, (min[2] + max[2]) / 2],
    ].some(([x, z]) => min[1] < Math.max(parkedAt, groundAt(x!, z!)) - UNDER_GROUND),
  );

/** The boxes the other builds block with that meet a box of metres. */
const otherBoxes = ({ shut, opened }: Standing, vehicleId: number, within: ModelBox): readonly ModelBox[] =>
  [
    ...shut
      .near(within.min, within.max)
      .filter((other) => other !== vehicleId)
      .flatMap((other) => shut.boxesOf(other)),
    ...opened.filter((part) => part.vehicleId !== vehicleId).map(({ box }) => box),
  ].filter((box) => meet(box, within));

const meet = (one: ModelBox, other: ModelBox): boolean =>
  one.min[0] <= other.max[0] &&
  one.max[0] >= other.min[0] &&
  one.min[1] <= other.max[1] &&
  one.max[1] >= other.min[1] &&
  one.min[2] <= other.max[2] &&
  one.max[2] >= other.min[2];

/** Whether two boxes share room; faces that only touch share none. */
const overlap = (one: ModelBox, other: ModelBox): boolean =>
  ([0, 1, 2] as const).every((axis) => one.min[axis] < other.max[axis] && one.max[axis] > other.min[axis]);

/** The box about all of `boxes`; none where there are none. */
const boxAbout = (boxes: readonly ModelBox[]): ModelBox | undefined => {
  if (boxes.length === 0) {
    return undefined;
  }
  const axes = [0, 1, 2] as const;
  return {
    min: axes.map((axis) => Math.min(...boxes.map((box) => box.min[axis]))) as Vec3,
    max: axes.map((axis) => Math.max(...boxes.map((box) => box.max[axis]))) as Vec3,
  };
};

/** Whether any box blocks one of `cells`. A site of wrecks has many boxes near a part, so each is met with first. */
const blocksAny = (boxes: readonly ModelBox[], cells: readonly Vec3[], blockSize: number): boolean => {
  if (cells.length === 0) {
    return false;
  }
  const wanted = new Set(cells.map((cell) => cell.join(',')));
  const axes = [0, 1, 2] as const;
  const within: ModelBox = {
    min: axes.map((axis) => Math.min(...cells.map((cell) => cell[axis])) * blockSize) as Vec3,
    max: axes.map((axis) => (Math.max(...cells.map((cell) => cell[axis])) + 1) * blockSize) as Vec3,
  };
  for (const box of boxes) {
    if (meet(box, within)) {
      for (const cell of cellsOfBox(box, blockSize)) {
        if (wanted.has(cell.join(','))) {
          return true;
        }
      }
    }
  }
  return false;
};

/** Whether `test` holds for a cell of the box, stopping at the first, however many cells the box has. */
const anyCell = (box: ModelBox, blockSize: number, test: (cell: Vec3) => boolean): boolean => {
  for (const cell of cellsOfBox(box, blockSize)) {
    if (test(cell)) {
      return true;
    }
  }
  return false;
};

/**
 * Whether a wall, a fixture, ground rising over the floor, another vehicle or someone who starts there is in the part's
 * swing. What is under the floor the build was parked on is its own footing, which a car on its belly reaches. The swing costs a loading frame
 * too much to look at for every part of a site full of wrecks, so it is looked at only where something is within reach.
 */
const obstructed = (
  { inventory, standing }: { inventory: Inventory; standing: Standing },
  { vehicleId, floor }: Parked,
  fittingId: string,
  { blockSize, walls = () => false, groundAt = () => Number.NEGATIVE_INFINITY, bodies = () => [] }: ParkingSite,
): boolean => {
  const { registry, vehicles } = inventory;
  const reach = vehiclePartReach(registry, vehicles, blockSize, { vehicleId, fittingId });
  // A cell more, so a box short of the reach that shares a cell with the swing is still asked after.
  const low = reach.min.map((value) => value - blockSize) as Vec3;
  const high = reach.max.map((value) => value + blockSize) as Vec3;
  const within = { min: low, max: high };
  const others = [...otherBoxes(standing, vehicleId, within), ...bodies(within).filter((body) => meet(body, within))];
  const inSite = ([x, y, z]: Vec3): boolean =>
    y >= floor && (walls(x, y, z) || (y + 0.5) * blockSize < groundAt((x + 0.5) * blockSize, (z + 0.5) * blockSize));
  if (others.length === 0 && !anyCell(within, blockSize, inSite)) {
    return false;
  }
  const swing = vehiclePartSwing(registry, vehicles, blockSize, { vehicleId, fittingId });
  return (
    swing.some(inSite) ||
    blocksAny(
      others,
      swing.filter((cell) => cell[1] >= floor),
      blockSize,
    )
  );
};

type Placed = ReturnType<typeof layoutVehiclePlacements>[number];

/** The parts the vehicle's state stands open, in the blueprint's order; those its placement opens are not among them. */
const opensByState = (registry: Registry, vehicle: Placed, seed: number): readonly string[] => {
  const { placementKey, wear, liquids, charge, open = [], removed } = vehicle;
  const state = vehicle.state === undefined ? undefined : registry.vehicleStates.get(vehicle.state);
  const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint);
  if (!(state && blueprint)) {
    return [];
  }
  const hand = {
    ...(wear && { wear }),
    ...(liquids && { liquids }),
    ...(charge && { charge }),
    open,
    ...(removed && { removed }),
  };
  const drawn = drawVehicleState(registry, { state, blueprint, placementKey, hand }, seed);
  return blueprint.fittings.map(({ id }) => id).filter((id) => drawn.open.includes(id) && !open.includes(id));
};

/** Registers `vehicle` with every part its state opens shut, resting as it then is. */
const parkShut = (inventory: Inventory, vehicle: Placed, { blockSize, seed }: ParkingSite) => {
  const { wear, liquids, charge, open, removed, state, stock, ...placement } = vehicle;
  const inputs = {
    ...(state && { state }),
    ...(wear && { wear }),
    ...(liquids && { liquids }),
    ...(charge && { charge }),
    ...(open && { open }),
  };
  const drawnOpen = opensByState(inventory.registry, vehicle, seed);
  const vehicleId = inventory.registerVehicle(placement, removed, { ...inputs, shut: drawnOpen }, (build) =>
    restedOrigin(inventory.registry, build, blockSize),
  );
  const [, height] = placement.origin;
  return {
    vehicleId,
    floor: Math.floor(height),
    parkedAt: height * blockSize,
    drawnOpen,
    placement,
    removed,
    inputs,
    stock,
  };
};

const envelopeOf = ({ shut, opened }: Standing, vehicleId: number, blockSize: number): SkyBounds[] => {
  const about = boxAbout([
    ...shut.boxesOf(vehicleId),
    ...opened.filter((part) => part.vehicleId === vehicleId).map(({ box }) => box),
  ]);
  if (!about) {
    return [];
  }
  return [
    {
      min: about.min.map((value) => Math.floor(value / blockSize)) as Vec3,
      max: about.max.map((value) => Math.ceil(value / blockSize)) as Vec3,
    },
  ];
};

/**
 * Where each parked vehicle stands and which parts its state opens stay shut, decided once for everything that reads
 * a site's vehicles. All of them start shut; then, in the order of the list and the blueprint, a part is opened and
 * left open where its whole swing is clear of everything as it stands by then and its open pose stays above the floor
 * and the ground. A part carried by one its state opens stays shut, since no swing here is made of two motions.
 * A part the placement opens by hand is the author's word: it stands open, and the vehicle rests on it.
 */
export const resolveLayoutVehicles = (
  registry: Registry,
  vehicles: readonly LayoutVehicle[],
  site: ParkingSite,
): ResolvedVehicles => {
  const { blockSize, seed } = site;
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, seed));
  const parked = layoutVehiclePlacements(vehicles, blockSize).map((vehicle) => parkShut(inventory, vehicle, site));
  const standing: Standing = { shut: VehicleParts.of(registry, inventory.vehicles, blockSize), opened: [] };
  const resolved = parked.map((build): ResolvedVehicle => {
    const { vehicleId, drawnOpen, placement, removed, inputs } = build;
    const { fittings } = inventory.vehicles.get(vehicleId)!;
    const riding = new Set(drawnOpen.flatMap((open) => [...carriedWith(fittings, open)].filter((id) => id !== open)));
    const shut = drawnOpen.filter((fittingId) => {
      if (riding.has(fittingId) || obstructed({ inventory, standing }, build, fittingId, site)) {
        return true;
      }
      const boxes = vehiclePartBoxesAt(registry, inventory.vehicles, blockSize, { vehicleId, fittingId, clock: 1 });
      if (sinks(boxes, build, site)) {
        return true;
      }
      standing.opened.push(...boxes.map((box) => ({ vehicleId, box })));
      return false;
    });
    return {
      placement: { ...placement, origin: inventory.vehicles.get(vehicleId)!.origin },
      removed,
      inputs: { ...inputs, ...(shut.length > 0 && { shut }) },
      ...(build.stock && { stock: build.stock }),
    };
  });
  return {
    vehicles: resolved,
    skyBoxes: parked.flatMap(({ vehicleId }) => envelopeOf(standing, vehicleId, blockSize)),
  };
};

/** Whether a cell is in a wall or a solid fixture the site stands: its buildings, and a city's own structures. */
export const siteWalls = (registry: Registry, site: Pick<Site, 'placements' | 'terrain'>): SolidAt =>
  placementSolidAt(registry, site.placements ?? [], site.terrain.kind === 'city' ? site.terrain.structures : []);

/** A site, and whoever starts in it, as far as it says. */
type ParkingOn = Pick<Site, 'vehicles' | 'placements' | 'terrain'> &
  Partial<Pick<Site, 'spawn' | 'actorSpawns' | 'hordeSpawns'>>;

/**
 * Everyone who stands as a site starts, feet in metres: the player, its actors and each member of its hordes where the
 * game stands them.
 */
const startingBodies = (
  registry: Registry,
  { spawn, actorSpawns = [], hordeSpawns = [] }: ParkingOn,
  ground: Pick<ParkingSite, 'blockSize' | 'groundAt'>,
): Spawned[] => {
  const metres = (pos: Readonly<Vec3>): Vec3 => pos.map((value) => value * ground.blockSize) as Vec3;
  return [
    ...(spawn ? [{ label: 'the player spawn', type: undefined, feet: spawn.pos }] : []),
    ...actorSpawns.map(({ spawn: { type, pos } }) => ({
      label: `a ${type} at [${pos.join(',')}]`,
      type: registry.actors.get(type),
      feet: metres(pos),
    })),
    ...hordeSpawns.flatMap((horde) => {
      const type = registry.actors.get(horde.type);
      return startingHordeStance(type, horde, ground).map((pos, member) => ({
        label: `member ${member} of the horde ${horde.id}`,
        type,
        feet: metres(pos),
      }));
    }),
  ];
};

/** The room of those who start by a box of metres, filed by every column a body reaches, once any is asked after. */
const siteBodies = (registry: Registry, site: ParkingOn, ground: Pick<ParkingSite, 'blockSize' | 'groundAt'>) => {
  const column = CHUNK * ground.blockSize;
  let filed: ColumnIndex<ModelBox> | undefined;
  return ({ min, max }: ModelBox): ModelBox[] => {
    filed ??= new ColumnIndex(startingBodies(registry, site, ground).map(spawnedBox), (box) =>
      boxColumns(box.min, box.max, column),
    );
    return [...new Set(filed.across(boxColumns(min, max, column)))];
  };
};

/** A site's parked vehicles, each tried against all that the site stands about it and everyone who starts there. */
export const resolveSiteVehicles = (
  registry: Registry,
  site: ParkingOn,
  ground: Omit<ParkingSite, 'walls' | 'bodies'>,
): ResolvedVehicles =>
  resolveLayoutVehicles(registry, site.vehicles ?? [], {
    ...ground,
    walls: siteWalls(registry, site),
    bodies: siteBodies(registry, site, ground),
  });

/**
 * Whether each vehicle a city stands, all of them a template's, is inside the city and clear of what the city places:
 * its buildings, its own structures, the other vehicles and everyone who starts there. `built` says whether a cell of
 * the built ground is solid: a vehicle stands on that, not on furniture or on a vehicle, its own cells least of all.
 * `vehicleBoxes` gives the boxes a vehicle blocks with as it was built, open doors and missing parts and all, which the
 * walls and the bodies are asked of too: the whole shut blueprint reserves no room for a swung door.
 */
export const cityVehicleIssues = (
  site: Pick<CitySite, 'registry' | 'vehicles' | 'placements' | 'terrain' | 'bounds' | 'spawn'> &
    Pick<CitySite, 'actorSpawns' | 'hordeSpawns'>,
  space: {
    readonly built: SolidAt;
    readonly groundAt: (xm: number, zm: number) => number;
    readonly vehicleBoxes: (placementKey: string) => readonly ModelBox[];
  },
): [path: string, message: string][] => {
  const { registry, bounds } = site;
  const walls = siteWalls(registry, site);
  const spawns = startingBodies(registry, site, { blockSize: TEMPLATE_BLOCK_SIZE, groundAt: space.groundAt });
  const city: ModelBox = {
    min: [bounds.x0 * TEMPLATE_BLOCK_SIZE, Number.NEGATIVE_INFINITY, bounds.z0 * TEMPLATE_BLOCK_SIZE],
    max: [bounds.x1 * TEMPLATE_BLOCK_SIZE, Number.POSITIVE_INFINITY, bounds.z1 * TEMPLATE_BLOCK_SIZE],
  };
  /** The vehicles already asked after, as they block, each with the box about all of its boxes. */
  const stood: { readonly name: string; readonly boxes: readonly ModelBox[]; readonly about: ModelBox }[] = [];
  return parkedClearanceIssues(
    registry,
    site.vehicles.map((vehicle) => ({
      vehicle,
      name: `the vehicle ${vehicle.placementKey}`,
      path: `.vehicles[${vehicle.placementKey}]`,
    })),
    {
      inside: ({ x0, z0, x1, z1 }) =>
        x0 >= bounds.x0 * TEMPLATE_BLOCK_SIZE &&
        z0 >= bounds.z0 * TEMPLATE_BLOCK_SIZE &&
        x1 <= bounds.x1 * TEMPLATE_BLOCK_SIZE &&
        z1 <= bounds.z1 * TEMPLATE_BLOCK_SIZE,
      solidAt: walls,
      spawns,
    },
    ({ vehicle: { position, placementKey }, path }) => {
      const [x, y, z] = position.map((value) => value / TEMPLATE_BLOCK_SIZE) as Vec3;
      const boxes = space.vehicleBoxes(placementKey);
      // As in the swing, what is under the floor the vehicle was parked on is its own footing.
      const cut = solidCellOf(boxes, (cx, cy, cz) => cy >= Math.floor(y) && walls(cx, cy, cz));
      // The shut blueprints reserve room apart, but a part opened by hand can leave it.
      const about = boxAbout(boxes);
      const struck = stood.filter(
        (other) =>
          about !== undefined &&
          overlap(about, other.about) &&
          boxes.some((box) => other.boxes.some((there) => overlap(box, there))),
      );
      if (about) {
        stood.push({ name: `the vehicle ${placementKey}`, boxes, about });
      }
      const outside =
        about !== undefined &&
        [0, 2].some((axis) => about.min[axis]! < city.min[axis]! || about.max[axis]! > city.max[axis]!);
      return [
        ...struck.map(({ name }): [string, string] => [path, `as it stands, overlaps ${name}`]),
        ...(outside ? [[`${path}.position`, 'as it stands, reaches outside site bounds'] as [string, string]] : []),
        ...(space.built(Math.floor(x), Math.round(y) - 1, Math.floor(z))
          ? []
          : [[`${path}.position`, 'vehicle must stand on a supported surface'] as [string, string]]),
        ...(cut
          ? [[`${path}.position`, `as it stands, overlaps solid cell [${cut.join(',')}]`] as [string, string]]
          : []),
        ...spawns
          .filter((spawn) => boxes.some((box) => meet(box, spawnedBox(spawn))))
          .map(({ label }): [string, string] => [path, `as it stands, reaches ${label}`]),
      ];
    },
  );
};

/** Packs what a placement stocks its fitted parts with. */
const packStock = (inventory: Inventory, vehicleId: number, stock: NonNullable<LayoutVehicle['stock']>): void => {
  const { fittings } = inventory.vehicles.get(vehicleId)!;
  for (const [fittingId, entries] of Object.entries(stock)) {
    const owner = fittings.find(({ id }) => id === fittingId)?.item;
    for (const { item, count } of entries) {
      const packed = inventory.create(item, count ?? 1);
      if (!owner?.pockets?.some((_, pocket) => inventory.add(packed, { kind: 'pocket', owner, pocket }))) {
        throw new Error(`Parked vehicle fitting "${fittingId}" cannot take its stocked "${item}"`);
      }
    }
  }
};

/** Builds each parked vehicle not yet built, as world setup resolved it, and packs its stock once. */
export const registerLayoutVehicles = (inventory: Inventory, vehicles: readonly ResolvedVehicle[]): void => {
  for (const { placement, removed, inputs, stock } of vehicles) {
    // A build whose last part left has ended, so its placement stays empty rather than being built anew.
    if (inventory.vehicles.hasEnded(placement.placementKey)) {
      continue;
    }
    const built = inventory.vehicles.idForPlacementKey(placement.placementKey) !== undefined;
    const vehicleId = inventory.registerVehicle(placement, removed, inputs);
    if (stock && !built) {
      packStock(inventory, vehicleId, stock);
    }
  }
};

/**
 * Solid and sight queries that count the site's parked vehicles, for callers that run without a session
 * (benchmarks): a session derives the same rule from its own inventory, so both agree on where a vehicle stands.
 */
export const layoutVehicleQueries = ({
  world,
  registry,
  entities,
  vehicles,
  blockSize,
}: {
  world: TerrainRead;
  registry: Registry;
  entities: BlockEntities;
  vehicles: readonly ResolvedVehicle[];
  blockSize: number;
}): { isSolid: SolidAt; isOpaque: SolidAt } => {
  const inventory = new Inventory(registry, undefined, entities);
  registerLayoutVehicles(inventory, vehicles);
  const parked = { vehicles: inventory.vehicles, blockSize };
  return {
    isSolid: worldSolid(world, registry, entities, parked),
    isOpaque: worldOpaque(world, registry, entities, parked),
  };
};
