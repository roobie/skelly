/**
 * Cargo spaces (`packages/deadvox/DESIGN.md`, "Vehicles", **Cargo space.**): room marked out on a load floor, whose
 * footprint on the inventory cell lattice is its one pocket. The free floor bounds where a player can drag one out;
 * fitting refuses room outside it or above its clearance, and a part placed into a fitted cargo space.
 */
import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Item, ItemFactory } from './items.ts';
import { type ItemDef, VEHICLE_ADDON_FACES, type VehicleFittingDef } from './schema.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';

/** A cargo space's size in inventory cells along x, y and z. */
export type CargoCells = readonly [x: number, y: number, z: number];

export type CargoSpaceDef = NonNullable<NonNullable<ItemDef['vehicle']>['cargoSpace']>;
type Container = NonNullable<ItemDef['container']>;

/** Exported collision is float metres; this absorbs its rounding against the cell lattice. */
const EPSILON = 1e-6;

/** Legal cells on a supporting part's capability-selected face. */
export interface PlacementRegion {
  readonly support: string;
  readonly plane: number;
  readonly face: (typeof VEHICLE_ADDON_FACES)[keyof typeof VEHICLE_ADDON_FACES];
  /** Free cells by `cellKey`, each with the metres clear above it. */
  readonly clearance: ReadonlyMap<string, number>;
  /**
   * The fitting that takes a cell, or leaves it less than a cell's nominal height, by `cellKey`; none where the floor
   * ends. Such a cell may still take a space whose drawn top clears, so ask `heightOver`'s callers whether it does.
   */
  readonly blockers: ReadonlyMap<string, string>;
  /** The lattice the load floor is drawn on, which cargo standing on it snaps to. */
  readonly lattice: Lattice;
}

type Lattice = PlacedFitting['lattice'];

/**
 * The plane of `lattice` nearest `value` along `axis`: a cargo space is a datum, so like every other it stands on
 * the drawn voxels of the floor it rests on (`packages/skelly-assets/tools/packages/thing-export/README.md`,
 * "Voxelized export").
 */
const snap = (lattice: Lattice, value: number, axis: number): number => {
  if (!lattice) {
    return value;
  }
  const origin = lattice.origin[axis]!;
  return origin + Math.round((value - origin) / lattice.grain) * lattice.grain;
};

/** `box` with each face on its nearest plane of `lattice`, where the drawn voxels put it. */
export const snapBox = (lattice: Lattice, { min, max }: ModelBox): ModelBox => ({
  min: [snap(lattice, min[0], 0), snap(lattice, min[1], 1), snap(lattice, min[2], 2)],
  max: [snap(lattice, max[0], 0), snap(lattice, max[1], 1), snap(lattice, max[2], 2)],
});

/** Cell (i, k) spans x from i to i + 1 cells and z from k to k + 1 cells, in the vehicle frame. */
const cellKey = (i: number, k: number): string => `${i},${k}`;

/** Inventory cells `metres` across over one load floor, each snapped to its `lattice` as cargo on it would be. */
interface FaceCells {
  readonly metres: number;
  readonly lattice: Lattice;
  readonly face: PlacementRegion['face'];
}

/** Cell indices along `axis`: those lying inside the span, or those it overlaps (touching excluded). */
const cellSpan = (
  { metres, lattice }: FaceCells,
  [low, high]: readonly [number, number],
  axis: number,
  inside: boolean,
) => {
  const cells: number[] = [];
  for (let n = Math.floor(low / metres) - 1; n <= Math.ceil(high / metres); n += 1) {
    const [from, to] = [snap(lattice, n * metres, axis), snap(lattice, (n + 1) * metres, axis)];
    const kept = inside ? from >= low - EPSILON && to <= high + EPSILON : from < high - EPSILON && to > low + EPSILON;
    if (kept) {
      cells.push(n);
    }
  }
  return cells;
};

const planCells = (cells: FaceCells, { min, max }: ModelBox, inside: boolean): string[] => {
  const [a, b] = cells.face.tangents;
  return cellSpan(cells, [min[a], max[a]], a, inside).flatMap((i) =>
    cellSpan(cells, [min[b], max[b]], b, inside).map((k) => cellKey(i, k)),
  );
};

/**
 * The face of a support's collision, in its own frame, that an add-on requiring `word` stands on: the plane furthest
 * along the face's normal, and the boxes that reach it.
 */
export const supportFace = (
  collision: readonly ModelBox[],
  word: keyof typeof VEHICLE_ADDON_FACES,
): { readonly plane: number; readonly boxes: readonly ModelBox[] } => {
  const { normal } = VEHICLE_ADDON_FACES[word];
  const plane = Math.max(...collision.map(({ max }) => max[normal]));
  return { plane, boxes: collision.filter(({ max }) => Math.abs(max[normal] - plane) < EPSILON) };
};

/**
 * A word opens its face; all regions share lattice and fitted-collision subtraction.
 */
export const placementRegion = (
  fittings: readonly PlacedFitting[],
  support: string,
  cellMetres: number,
  addon: NonNullable<PlacedFitting['addon']>,
): PlacementRegion | undefined => {
  const floor = fittings.find(({ id }) => id === support);
  if (!floor?.capabilities.includes(addon.requires)) {
    return undefined;
  }
  const face = VEHICLE_ADDON_FACES[addon.requires];
  const { plane, boxes } = supportFace(floor.collision, addon.requires);
  const { lattice } = floor;
  const cells: FaceCells = { metres: cellMetres, lattice, face };
  const clearance = new Map<string, number>();
  for (const faceBox of boxes) {
    for (const key of planCells(cells, faceBox, true)) {
      clearance.set(key, addon.openClearanceCells ? addon.openClearanceCells * cellMetres : Number.POSITIVE_INFINITY);
    }
  }
  const blockers = new Map<string, string>();
  for (const fitting of fittings) {
    for (const box of fitting === floor ? [] : drawnRoom(fittings, fitting)) {
      narrow({ clearance, blockers }, { box, by: fitting.id }, plane, cells);
    }
  }
  return { support, plane, face, clearance, blockers, lattice };
};

/** A thin add-on may fit below an obstruction within the first cell, so keep its actual clearance. */
const narrow = (
  { clearance, blockers }: { clearance: Map<string, number>; blockers: Map<string, string> },
  { box, by }: { box: ModelBox; by: string },
  plane: number,
  cells: FaceCells,
): void => {
  const axis = cells.face.normal;
  if (box.max[axis] <= plane + EPSILON) {
    return;
  }
  const standing = box.min[axis] <= plane + EPSILON;
  for (const key of planCells(cells, box, false).filter((at) => clearance.has(at))) {
    if (standing) {
      clearance.delete(key);
      blockers.set(key, by);
    } else {
      const above = box.min[axis] - plane;
      if (above < clearance.get(key)!) {
        clearance.set(key, above);
        if (above < cells.metres - EPSILON) {
          blockers.set(key, by);
        }
      }
    }
  }
};

/** A cargo space's pocket: its footprint, whatever its height, forward by across. */
export const cargoGrid = ([x, , z]: CargoCells, { handlingSimSeconds, wideReason }: CargoSpaceDef): Container => ({
  pockets: [{ grid: [z, x], handlingSimSeconds }],
  ...(wideReason === undefined ? {} : { wideReason }),
});

const bounds = (boxes: readonly ModelBox[]): ModelBox => ({
  min: [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]!))) as [number, number, number],
  max: [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis]!))) as [number, number, number],
});

/** Whether two boxes share room, touching excluded. */
export const overlaps = (a: ModelBox, b: ModelBox): boolean =>
  [0, 1, 2].every((axis) => a.min[axis]! < b.max[axis]! - EPSILON && b.min[axis]! < a.max[axis]! - EPSILON);

/** The container `item`'s pockets belong to: a cargo space's comes from its own size, every other item's from its type. */
export const itemContainer = (
  registry: Registry,
  { type, cargo }: Pick<Item, 'type' | 'cargo'>,
): ItemDef['container'] => {
  const def = registry.items.get(type)!;
  return cargo && def.vehicle?.cargoSpace ? cargoGrid(cargo, def.vehicle.cargoSpace) : def.container;
};

type Addon = NonNullable<PlacedFitting['addon']>;

/**
 * The whole cells of height clear over every cell of the footprint of `cells` laid from floor cell (`i0`, `k0`), up to
 * the addon's open clearance, by where each level's top is drawn: none where any of it is off the floor or its first
 * level does not clear.
 */
const heightOver = (
  { face, clearance, lattice, plane }: PlacementRegion,
  [i0, k0]: readonly [number, number],
  cells: CargoCells,
  { addon, cellMetres }: { readonly addon: Addon; readonly cellMetres: number },
): number => {
  const [a, b] = face.tangents;
  let clear = (addon.openClearanceCells ?? 1) * cellMetres;
  for (let i = 0; i < cells[a]!; i += 1) {
    for (let k = 0; k < cells[b]!; k += 1) {
      clear = Math.min(clear, clearance.get(cellKey(i0 + i, k0 + k)) ?? 0);
      // Off the floor or under a part that leaves nothing, whatever a block there would be drawn as.
      if (clear <= EPSILON) {
        return 0;
      }
    }
  }
  // The block is drawn on the floor's lattice, so its drawn top is what must clear what is above.
  const axis = face.normal;
  const top = (levels: number) => snap(lattice, plane + levels * cellMetres, axis) - snap(lattice, plane, axis);
  // The drawn top may sit below the nominal one, so a level the clearance falls just short of is tried too.
  let height = Math.min(Math.floor(clear / cellMetres + EPSILON) + 1, addon.openClearanceCells ?? 1);
  while (height > 0 && top(height) > clear + EPSILON) {
    height -= 1;
  }
  return height;
};

/** The `at` of a fitting whose footprint of `cells` starts at floor cell (`i0`, `k0`). */
const spotAt = (
  { plane, face }: PlacementRegion,
  [i0, k0]: readonly [number, number],
  cells: CargoCells,
  cellMetres: number,
): [number, number, number] => {
  const [a, b] = face.tangents;
  const at: [number, number, number] = [0, 0, 0];
  at[face.normal] = plane;
  at[a] = (i0 + cells[a]! / 2) * cellMetres;
  at[b] = (k0 + cells[b]! / 2) * cellMetres;
  return at;
};

/**
 * Where on `floor` a cargo space with the footprint of `cells` could stand, as the `at` of its fitting: every cell of
 * the footprint has room for a first level (`heightOver`). The spots with most height come first, in lattice order among
 * equals. Whether it fits at one is `fitIssue`'s.
 */
export const footprintSpots = (
  floor: PlacementRegion,
  cells: CargoCells,
  room: { readonly addon: Addon; readonly cellMetres: number },
): [number, number, number][] => {
  const spots: { at: [number, number, number]; height: number }[] = [];
  for (const key of floor.clearance.keys()) {
    const corner = key.split(',').map(Number) as [number, number];
    const height = heightOver(floor, corner, cells, room);
    if (height > 0) {
      spots.push({ at: spotAt(floor, corner, cells, room.cellMetres), height });
    }
  }
  return spots.sort((first, second) => second.height - first.height).map(({ at }) => at);
};

/** A cell of a load floor, by its indices along the face's two tangents (`PlacementRegion.face.tangents`). */
export type FloorCell = readonly [a: number, b: number];

/** A load floor mapped once for a cargo space: its free cells, and what takes the rest. */
export interface CargoFloor {
  readonly region: PlacementRegion;
  readonly addon: Addon;
  readonly cellMetres: number;
}

export const cargoFloor = (
  fittings: readonly PlacedFitting[],
  support: string,
  addon: Addon,
  cellMetres: number,
): CargoFloor | undefined => {
  const region = placementRegion(fittings, support, cellMetres, addon);
  return region && { region, addon, cellMetres };
};

/** A cell that stops a rectangle, and the fitting that takes it; no part where the floor ends. */
export interface StoppedCell {
  readonly cell: FloorCell;
  readonly part: string | undefined;
}

/** Where a proposed cargo space stands, and its size: what the fit command, the held job and the commit all carry. */
export interface CargoPlacement {
  readonly at: [number, number, number];
  readonly supportedBy: string[];
  readonly cargo: [number, number, number];
}

/** What a drag or an outline on a floor comes to. */
export interface CargoSizing {
  /** The rectangle's opposite corners, both inside it. */
  readonly low: FloorCell;
  readonly high: FloorCell;
  /** Its size in cells along x, y and z; no height where it is refused. */
  readonly cells: CargoCells;
  /** The cells that stopped it, in the order the rectangle met them. */
  readonly stopped: readonly StoppedCell[];
  /** Undefined where nothing can stand there: the first cell is taken, or a fixed outline does not clear. */
  readonly placement: CargoPlacement | undefined;
}

const stoppedAt = (floor: CargoFloor, cell: FloorCell): StoppedCell | undefined =>
  heightOver(floor.region, cell, [1, 1, 1], floor) > 0
    ? undefined
    : { cell, part: floor.region.blockers.get(cellKey(...cell)) };

/** A cell of a mapped floor as a plan draws it: whether a space can stand on it, else the fitting in its way. */
export interface FloorSquare {
  readonly cell: FloorCell;
  readonly free: boolean;
  readonly part: string | undefined;
}

/** Every cell of `floor`, the free and the taken; where the floor ends there is none. */
export const floorSquares = (floor: CargoFloor): FloorSquare[] =>
  [...new Set([...floor.region.clearance.keys(), ...floor.region.blockers.keys()])].map((key) => {
    const cell = key.split(',').map(Number) as [number, number];
    const stopped = stoppedAt(floor, cell);
    return { cell, free: stopped === undefined, part: stopped?.part };
  });

/** The whole numbers from `from` to `to`, both among them. */
const through = (from: number, to: number): number[] =>
  Array.from({ length: Math.abs(to - from) + 1 }, (_, step) => from + (to < from ? -step : step));

const cellsBetween = (low: FloorCell, high: FloorCell): FloorCell[] =>
  through(low[0], high[0]).flatMap((i) => through(low[1], high[1]).map((k): FloorCell => [i, k]));

/**
 * Whether `footprint` is wider or deeper than the mapped floor. A command or a save names it, so it is asked before the
 * cells are listed, however many that would be.
 */
const outgrows = ({ face, clearance, blockers }: PlacementRegion, footprint: readonly [number, number]): boolean => {
  const mapped = [...clearance.keys(), ...blockers.keys()].map((key) => key.split(',').map(Number));
  return face.tangents.some((_, side) => {
    const indices = mapped.map((cell) => cell[side]!);
    return footprint[side]! > Math.max(...indices) - Math.min(...indices) + 1;
  });
};

/**
 * The rectangle grown from `anchor` toward `to` by full strips, in the order the straight line between them crosses
 * cell boundaries, the first tangent first where it crosses two at once. A strip with a taken cell stops its own
 * direction for good and the other goes on. It depends on the two cells alone, so dragging back frees a stopped edge.
 */
const grownFrom = (floor: CargoFloor, anchor: FloorCell, to: FloorCell) => {
  const want = [Math.abs(to[0] - anchor[0]), Math.abs(to[1] - anchor[1])] as const;
  const toward = [Math.sign(to[0] - anchor[0]), Math.sign(to[1] - anchor[1])] as const;
  const reached: [number, number] = [0, 0];
  const halted = [false, false];
  const stopped: StoppedCell[] = [];
  const end = (side: 0 | 1): number => anchor[side] + toward[side] * reached[side];
  for (;;) {
    const open = ([0, 1] as const).filter((side) => !halted[side] && reached[side] < want[side]);
    if (open.length === 0) {
      break;
    }
    // The next crossing along an axis lies at (2 reached + 1) / (2 want) of the line.
    const [axis] = open.sort((a, b) => (2 * reached[a] + 1) * want[b] - (2 * reached[b] + 1) * want[a] || a - b) as [
      0 | 1,
    ];
    const other = axis === 0 ? 1 : 0;
    const edge = end(axis) + toward[axis];
    const blocked = through(anchor[other], end(other)).flatMap((along) => {
      const cell: FloorCell = axis === 0 ? [edge, along] : [along, edge];
      return stoppedAt(floor, cell) ?? [];
    });
    if (blocked.length > 0) {
      halted[axis] = true;
      stopped.push(...blocked);
    } else {
      reached[axis] += 1;
    }
  }
  const corner: FloorCell = [end(0), end(1)];
  return {
    low: [Math.min(anchor[0], corner[0]), Math.min(anchor[1], corner[1])] as const,
    high: [Math.max(anchor[0], corner[0]), Math.max(anchor[1], corner[1])] as const,
    stopped,
  };
};

/**
 * The cargo space the two cells `anchor` and `to` mark out, at the most height the whole rectangle clears. A loaded
 * space keeps its `footprint`, in tangent order: its outline starts at `anchor`, its lowest cell, and `to` is not read.
 */
export const sizeCargo = (
  floor: CargoFloor,
  anchor: FloorCell,
  to: FloorCell,
  footprint?: readonly [number, number],
): CargoSizing => {
  let low = anchor;
  let high = anchor;
  let stopped: readonly StoppedCell[];
  if (footprint && outgrows(floor.region, footprint)) {
    return { low, high, cells: [0, 0, 0], stopped: [], placement: undefined };
  }
  if (footprint) {
    high = [anchor[0] + footprint[0] - 1, anchor[1] + footprint[1] - 1];
    stopped = cellsBetween(low, high).flatMap((cell) => stoppedAt(floor, cell) ?? []);
  } else {
    const taken = stoppedAt(floor, anchor);
    if (taken) {
      stopped = [taken];
    } else {
      ({ low, high, stopped } = grownFrom(floor, anchor, to));
    }
  }
  const [a, b] = floor.region.face.tangents;
  const cells: [number, number, number] = [0, 0, 0];
  cells[a] = high[0] - low[0] + 1;
  cells[b] = high[1] - low[1] + 1;
  cells[floor.region.face.normal] = heightOver(floor.region, low, cells, floor);
  const placement =
    cells[floor.region.face.normal] > 0
      ? { at: spotAt(floor.region, low, cells, floor.cellMetres), supportedBy: [floor.region.support], cargo: cells }
      : undefined;
  return { low, high, cells, stopped, placement };
};

/** A cargo space's footprint as `sizeCargo` takes it. */
export const cargoFootprint = ({ region }: CargoFloor, cells: CargoCells): [number, number] => {
  const [a, b] = region.face.tangents;
  return [cells[a]!, cells[b]!];
};

/** The lowest cell of the footprint of `cells` centred on `at`. */
export const cargoCorner = (
  { region, cellMetres }: CargoFloor,
  at: readonly [number, number, number],
  cells: CargoCells,
): FloorCell => {
  const [a, b] = region.face.tangents;
  return [Math.round(at[a] / cellMetres - cells[a]! / 2), Math.round(at[b] / cellMetres - cells[b]! / 2)];
};

/**
 * Whether `proposed` is a placement and size `sizeCargo` makes on `floor`. A space that carries a load must also keep
 * the footprint of `load`.
 */
export const madeBySizing = (
  floor: CargoFloor,
  proposed: { readonly at: readonly [number, number, number]; readonly cargo: CargoCells },
  load: CargoCells | undefined,
): boolean => {
  const footprint = cargoFootprint(floor, load ?? proposed.cargo);
  const corner = cargoCorner(floor, proposed.at, proposed.cargo);
  const made = sizeCargo(floor, corner, corner, footprint).placement;
  return (
    made?.cargo.every((cells, axis) => cells === proposed.cargo[axis]) === true &&
    made.at.every((value, axis) => value === proposed.at[axis])
  );
};

/**
 * The room a fitting takes up in the build: what fit checks and inertia read. It is the part's collision, except for a
 * reservation, which takes room and has nothing to meet.
 */
export const roomBoxes = ({
  collision,
  reserved,
}: Pick<PlacedFitting, 'collision' | 'reserved'>): readonly ModelBox[] => (reserved ? [reserved] : collision);

/** A fitting's room as drawn: a cargo space's cell block snapped onto the load floor it rests on. */
const drawnRoom = (fittings: readonly PlacedFitting[], fitting: PlacedFitting): readonly ModelBox[] => {
  if (!fitting.cargo) {
    return roomBoxes(fitting);
  }
  const floor = fittings.find(
    ({ id, capabilities }) => fitting.supportedBy.includes(id) && capabilities.includes('load_floor'),
  );
  return roomBoxes(fitting).map((box) => snapBox(floor?.lattice, box));
};

const addonIssue = (
  present: readonly PlacedFitting[],
  candidate: PlacedFitting,
  cellMetres: number,
): string | undefined => {
  const block = bounds(roomBoxes(candidate));
  const addon = candidate.addon!;
  const subject = candidate.cargo ? 'a cargo space' : 'an add-on';
  const floors = candidate.supportedBy.flatMap((id) => placementRegion(present, id, cellMetres, addon) ?? []);
  if (floors.length === 0 || floors.length !== candidate.supportedBy.length) {
    return `${subject} must rest on a ${addon.requires.replaceAll('_', ' ')}`;
  }
  const floor = floors.find(
    ({ plane, lattice, face }) => Math.abs(plane - snap(lattice, block.min[face.normal], face.normal)) < EPSILON,
  );
  if (!floor) {
    return `${subject} must stand on its support’s face`;
  }
  const [a, b] = floor.face.tangents;
  const [i0, k0] = [block.min[a] / cellMetres, block.min[b] / cellMetres];
  if (Math.abs(i0 - Math.round(i0)) > EPSILON || Math.abs(k0 - Math.round(k0)) > EPSILON) {
    return `${subject} must lie on the inventory cell lattice`;
  }
  const cells = candidate.cargo?.cells ?? [
    Math.ceil((block.max[0] - block.min[0]) / cellMetres),
    Math.ceil((block.max[1] - block.min[1]) / cellMetres),
    Math.ceil((block.max[2] - block.min[2]) / cellMetres),
  ];
  let clear = Number.POSITIVE_INFINITY;
  for (let i = 0; i < cells[a]!; i += 1) {
    for (let k = 0; k < cells[b]!; k += 1) {
      const above = floor.clearance.get(cellKey(Math.round(i0) + i, Math.round(k0) + k));
      if (above === undefined) {
        return `${subject} must lie within the free floor of ${floor.support}`;
      }
      clear = Math.min(clear, above);
    }
  }
  const drawn = snapBox(floor.lattice, block);
  return drawn.max[floor.face.normal] - drawn.min[floor.face.normal] > clear + EPSILON
    ? `${subject} must not rise above the clearance over ${floor.support}`
    : undefined;
};

/**
 * Why `candidate` can't be fitted beside `present`: add-ons need their word's free region and all parts must
 * stay out of fitted cargo spaces.
 */
export const fitIssue = (
  present: readonly PlacedFitting[],
  candidate: PlacedFitting,
  cellMetres: number,
): string | undefined => {
  if (candidate.addon) {
    const issue = addonIssue(present, candidate, cellMetres);
    if (issue) {
      return issue;
    }
  }
  const all = [...present, candidate];
  // Cargo is compared as drawn on both sides, or two spaces side by side could meet by their authored floats.
  const room = drawnRoom(all, candidate);
  const hold = present.find(
    (fitting) => fitting.cargo && drawnRoom(all, fitting).some((box) => room.some((other) => overlaps(box, other))),
  );
  return hold && `${candidate.id} would stand inside cargo space ${hold.id}`;
};

/** `item` as it will be once fitted at `cargo`, for judging a fit: the item itself changes only as the fit commits. */
export const sizedAs = (item: Item, cargo: CargoCells | undefined): Item =>
  cargo ? { ...item, cargo: [...cargo], pockets: item.pockets ?? [[]] } : item;

/**
 * Disassembly keeps size and contents on the item so refitting cannot erase either
 * (`packages/deadvox/DESIGN.md`, "Vehicles").
 */
export const cargoSpaceItem = (factory: ItemFactory, registry: Registry, type: string, cells: CargoCells): Item => {
  const item = factory.create(registry, type, 1);
  item.cargo = [...cells];
  item.pockets = [[]];
  return item;
};

/** The fitting that refits a cargo space item at its own size. */
export const cargoFitting = (
  item: Item,
  placement: Pick<VehicleFittingDef, 'id' | 'at' | 'supportedBy'>,
): VehicleFittingDef => {
  if (!item.cargo) {
    throw new Error(`Item ${item.uid} has no cargo space size`);
  }
  return { ...placement, part: item.type, cargo: [...item.cargo] };
};
