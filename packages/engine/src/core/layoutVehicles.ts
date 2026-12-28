import type { ModelBox } from '@skelly/thing-core/schema';
import { parkedClearanceIssues, placementSolidAt } from './authoredLayout.ts';
import { BlockEntities } from './blockEntities.ts';
import type { CitySite } from './citySite.ts';
import { worldOpaque, worldSolid } from './collision.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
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
 * Whether a wall, a fixture, ground rising over the floor or another vehicle is in the part's swing. What is under the
 * floor the build was parked on is its own footing, which a car on its belly reaches. The swing costs a loading frame
 * too much to look at for every part of a site full of wrecks, so it is looked at only where something is within reach.
 */
const obstructed = (
  { inventory, standing }: { inventory: Inventory; standing: Standing },
  { vehicleId, floor }: Parked,
  fittingId: string,
  { blockSize, walls = () => false, groundAt = () => Number.NEGATIVE_INFINITY }: ParkingSite,
): boolean => {
  const { registry, vehicles } = inventory;
  const reach = vehiclePartReach(registry, vehicles, blockSize, { vehicleId, fittingId });
  // A cell more, so a box short of the reach that shares a cell with the swing is still asked after.
  const low = reach.min.map((value) => value - blockSize) as Vec3;
  const high = reach.max.map((value) => value + blockSize) as Vec3;
  const others = otherBoxes(standing, vehicleId, { min: low, max: high });
  const inSite = ([x, y, z]: Vec3): boolean =>
    y >= floor && (walls(x, y, z) || (y + 0.5) * blockSize < groundAt((x + 0.5) * blockSize, (z + 0.5) * blockSize));
  if (others.length === 0 && !anyCell({ min: low, max: high }, blockSize, inSite)) {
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
  const { wear, liquids, charge, open, removed, state, ...placement } = vehicle;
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
  };
};

const envelopeOf = ({ shut, opened }: Standing, vehicleId: number, blockSize: number): SkyBounds[] => {
  const boxes = [
    ...shut.boxesOf(vehicleId),
    ...opened.filter((part) => part.vehicleId === vehicleId).map(({ box }) => box),
  ];
  if (boxes.length === 0) {
    return [];
  }
  const axes = [0, 1, 2] as const;
  return [
    {
      min: axes.map((axis) => Math.floor(Math.min(...boxes.map((box) => box.min[axis])) / blockSize)) as Vec3,
      max: axes.map((axis) => Math.ceil(Math.max(...boxes.map((box) => box.max[axis])) / blockSize)) as Vec3,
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

/** A site's parked vehicles, each tried against all that the site stands about it. */
export const resolveSiteVehicles = (
  registry: Registry,
  site: Pick<Site, 'vehicles' | 'placements' | 'terrain'>,
  ground: Omit<ParkingSite, 'walls'>,
): ResolvedVehicles =>
  resolveLayoutVehicles(registry, site.vehicles ?? [], { ...ground, walls: siteWalls(registry, site) });

/**
 * Whether each vehicle a city stands, all of them a template's, is inside the city and clear of what the city places:
 * its buildings, its own structures, the other vehicles and everyone who starts there. `built` says whether a cell of
 * the built ground is solid: a vehicle stands on that, not on furniture or on a vehicle, its own cells least of all.
 */
export const cityVehicleIssues = (
  site: Pick<CitySite, 'registry' | 'vehicles' | 'placements' | 'terrain' | 'bounds' | 'spawn'> &
    Pick<CitySite, 'actorSpawns' | 'hordeSpawns'>,
  space: { readonly built: SolidAt },
): [path: string, message: string][] => {
  const { registry, bounds } = site;
  const metres = ([x, y, z]: Readonly<Vec3>): Vec3 => [
    x * TEMPLATE_BLOCK_SIZE,
    y * TEMPLATE_BLOCK_SIZE,
    z * TEMPLATE_BLOCK_SIZE,
  ];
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
      solidAt: siteWalls(registry, site),
      spawns: [
        { label: 'the player spawn', type: undefined, feet: site.spawn.pos },
        ...site.actorSpawns.map(({ spawn: { type, pos } }) => ({
          label: `a ${type} at [${pos.join(',')}]`,
          type: registry.actors.get(type),
          feet: metres(pos),
        })),
        ...site.hordeSpawns.map(({ id, type, pos }) => ({
          label: `the horde ${id}`,
          type: registry.actors.get(type),
          feet: metres(pos),
        })),
      ],
    },
    ({ vehicle: { position }, path }) => {
      const [x, y, z] = position.map((value) => value / TEMPLATE_BLOCK_SIZE) as Vec3;
      return space.built(Math.floor(x), Math.round(y) - 1, Math.floor(z))
        ? []
        : [[`${path}.position`, 'vehicle must stand on a supported surface']];
    },
  );
};

/** Builds each parked vehicle not yet built, as world setup resolved it. */
export const registerLayoutVehicles = (inventory: Inventory, vehicles: readonly ResolvedVehicle[]): void => {
  for (const { placement, removed, inputs } of vehicles) {
    // A build whose last part left has ended, so its placement stays empty rather than being built anew.
    if (!inventory.vehicles.hasEnded(placement.placementKey)) {
      inventory.registerVehicle(placement, removed, inputs);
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
