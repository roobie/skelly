/**
 * Whether the car may move where a part job would put it: down onto its belly as it loses its wheels, or up as it takes
 * one. See `packages/deadvox/docs/vehicles.md`, "A car without wheels".
 */
import type { ModelBox } from '@skelly/thing-core/schema';
import { actionText } from './actionText.ts';
import { bodyInTheWay } from './blockEntities.ts';
import type { Registry } from './content.ts';
import {
  boxSource,
  boxWithin,
  type ConvexPiece,
  type ConvexSource,
  convexPiece,
  type TurnedBox,
  transformSource,
} from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import { pilesWhere } from './furnitureMove.ts';
import type { Inventory } from './inventory.ts';
import { type Body, bodyBounds, bodyOverlapsPieces } from './physics.ts';
import type { SlopeAt } from './rampGround.ts';
import { stowedBodies } from './stowage.ts';
import { placeFitting } from './vehicleBlueprint.ts';
import { emptyPlaces, type VehicleInstance } from './vehicleInstances.ts';
import { KeptGeometry, shapeKey } from './vehicleKept.ts';
import { planLaying, rolls } from './vehicleLaying.ts';
import {
  type GroundAt,
  type LieBuild,
  type PosedPart,
  posedParts,
  rampStandsIn,
  restingFrame,
  type Unheld,
} from './vehicleLie.ts';
import { VehicleOccupancy } from './vehicleOccupancy.ts';
import {
  applyPose,
  bodyPoseOf,
  carriedPose,
  composePoses,
  IDENTITY_POSE,
  invertPose,
  type ParkedPlacement,
  type RigidPose,
  samePose,
} from './vehiclePose.ts';
import { buildFramePose, livePartBoxes, placedPose } from './vehicleProjection.ts';

type Fittings = VehicleInstance['fittings'];
type SolidAt = (x: number, y: number, z: number) => boolean;

/** What a car moving under a job meets. Cells are blocks of the world; all else is metres. */
export interface SettleSurroundings {
  /** Terrain and furniture. */
  readonly solid: SolidAt;
  /** The lowest row anything falls to. */
  readonly floorY: number;
  /** Terrain alone: what the car may be in where it starts, and into the earth of which a held car's tyre may go. */
  readonly terrain: SolidAt;
  /** The terrain's surface, with its slopes. */
  readonly ground: GroundAt;
  readonly slopes: SlopeAt;
  /** Whether the column over the block (`x`, `z`) is there to be read. */
  readonly loaded: (x: number, z: number) => boolean;
  readonly otherBuildOverlaps: (piece: ConvexPiece, exceptVehicleId: number, margin: number) => boolean;
  /** The player's body; undefined while it sits in a seat. */
  readonly player: () => Body | undefined;
  readonly others: () => Iterable<Body>;
  /** The build the player sits in; undefined on foot. */
  readonly seatedIn: () => number | undefined;
}

export interface Settling {
  /** Why the job may not go on. */
  readonly refusal?: string;
  /** Something had to be laid, or the spare was itself in the way, so which pile the spare leaves may decide the answer. */
  readonly laid?: true;
  /** Where the car is carried to as the job ends, when it moves. */
  readonly carried?: RigidPose;
  /** The cells on and under the car as it stands and will lie, where a part taken off must not be laid. */
  readonly keepClear?: SolidAt;
}

/** How deep a part may reach into a solid cell or another build and still count as touching it. */
const TOUCHING = 0.03;
/** How far above the car a body or a thing is still on it. */
const ON_IT = 0.05;
/** The farthest any corner moves between the poses the way there is tried at. */
const SWEEP_STEP = 0.1;
/** How far under the car's lowest point a thing still lies under it. */
const UNDER_IT = 0.75;

const wheelsOf = (registry: Registry, fittings: Fittings): Fittings =>
  fittings.filter(({ item }) => rolls(registry, item.type));

const incomingWheels = (registry: Registry, vehicle: VehicleInstance, after: Fittings): Fittings =>
  wheelsOf(registry, after).filter(({ id }) => !vehicle.fittings.some((fitting) => fitting.id === id));

/** Where the build's wheels sit or can sit, in the vehicle frame. */
const hubsOf = (registry: Registry, vehicle: VehicleInstance, after: Fittings): readonly Readonly<Vec3>[] => {
  const hubSites = vehicle.sites.filter(({ service }) => {
    const capability = service && registry.vehicleMounts.get(service.mount)?.capability;
    return capability === 'wheel' || capability === 'track';
  });
  const wheels = [...wheelsOf(registry, vehicle.fittings), ...wheelsOf(registry, after)];
  return [...new Map([...wheels, ...hubSites].map(({ at }) => [at.join(), at])).values()];
};

/** Gives what `make` does for `key`, kept from before where its keeper still has it. */
type Keep = <T>(key: string, make: () => T) => T;

const MADE_EACH_TIME: Keep = (_, make) => make();

/**
 * The solid pieces of `of` among the `fittings` the build has: the same fittings are asked for as the car's shape, its
 * new wheel's and its tyres'.
 */
const solidsOf =
  (registry: Registry, vehicle: VehicleInstance, keep: Keep = MADE_EACH_TIME) =>
  (fittings: Fittings, of: Fittings = fittings): readonly ConvexSource[] => {
    if (of.length === 0) {
      return [];
    }
    const boxes = keep(`boxes:${shapeKey(registry, fittings)}`, () =>
      livePartBoxes(registry, { ...vehicle, fittings }, new Map()),
    );
    return of.flatMap(({ id }) => boxes.get(id)!.pieces);
  };

function* cellsUnder({ bounds }: Pick<PosedPart, 'bounds'>, blockSize: number): Generator<Vec3> {
  const [low, high] = [bounds.min, bounds.max].map((corner) => corner.map((value) => value / blockSize));
  for (let x = Math.floor(low![0]!); x < Math.ceil(high![0]!); x++) {
    for (let y = Math.floor(low![1]!); y < Math.ceil(high![1]!); y++) {
      for (let z = Math.floor(low![2]!); z < Math.ceil(high![2]!); z++) {
        yield [x, y, z];
      }
    }
  }
}

const cellBox = (cell: Readonly<Vec3>, blockSize: number): TurnedBox => ({
  centre: cell.map((value) => (value + 0.5) * blockSize) as Vec3,
  half: [blockSize / 2, blockSize / 2, blockSize / 2],
  yaw: 0,
});

/**
 * Whether two boxes overlap by more than `deeper` on every axis. No piece is nearer a thing than its bounds are, so
 * a part this turns down is never built to be asked.
 */
const overlaps = (a: ModelBox, b: ModelBox, deeper = 0): boolean =>
  ([0, 1, 2] as const).every(
    (axis) => Math.min(a.max[axis], b.max[axis]) - Math.max(a.min[axis], b.min[axis]) > deeper,
  );

/** The smallest box holding every part. */
const enclosing = (parts: readonly PosedPart[]): ModelBox => ({
  min: [0, 1, 2].map((axis) => Math.min(...parts.map(({ bounds }) => bounds.min[axis]!))) as Vec3,
  max: [0, 1, 2].map((axis) => Math.max(...parts.map(({ bounds }) => bounds.max[axis]!))) as Vec3,
});

/**
 * The cells in the columns the pieces cover, from under the car's lowest point to the first row free above what each
 * column holds, which is where a thing on the car lies. `occupied` adds the cells the standing build claims.
 */
const shadowOf = (
  parts: readonly PosedPart[],
  blockSize: number,
  into: Map<string, Vec3>,
  occupied: readonly Readonly<Vec3>[] = [],
): void => {
  if (parts.length === 0) {
    return;
  }
  const lowest = Math.min(...parts.map(({ bounds }) => bounds.min[1]));
  const floor = Math.floor((lowest - UNDER_IT) / blockSize);
  const tops = new Map<string, readonly [number, number, number]>();
  const reach = (x: number, z: number, top: number) => {
    const key = `${x},${z}`;
    tops.set(key, [x, z, Math.max(tops.get(key)?.[2] ?? top, top)]);
  };
  for (const [x, y, z] of occupied) {
    reach(x, z, y + 1);
  }
  // By each piece's bounds: its own outline differs little while the car leans no more than ground holds it.
  for (const {
    bounds: { min, max },
  } of parts) {
    for (let x = Math.floor((min[0] + ON_IT) / blockSize); x * blockSize < max[0] - ON_IT; x++) {
      for (let z = Math.floor((min[2] + ON_IT) / blockSize); z * blockSize < max[2] - ON_IT; z++) {
        reach(x, z, Math.ceil(max[1] / blockSize));
      }
    }
  }
  for (const [x, z, top] of tops.values()) {
    for (let y = floor; y <= top; y++) {
      into.set(`${x},${y},${z}`, [x, y, z]);
    }
  }
};

/** A frame part of the way from `a` to `b`. */
const between = (a: RigidPose, b: RigidPose, share: number): RigidPose => {
  const origin: ParkedPlacement = { position: [0, 0, 0], yaw: 0 };
  const [from, to] = [bodyPoseOf(origin, a), bodyPoseOf(origin, b)];
  const dot = (['x', 'y', 'z', 'w'] as const).reduce((sum, key) => sum + from.rotation[key] * to.rotation[key], 0);
  const sign = dot < 0 ? -1 : 1;
  const mix = (start: number, end: number) => start + (end - start) * share;
  const [x, y, z, w] = (['x', 'y', 'z', 'w'] as const).map((key) =>
    mix(from.rotation[key], to.rotation[key] * sign),
  ) as [number, number, number, number];
  const length = Math.sqrt(x * x + y * y + z * z + w * w);
  return carriedPose(origin, {
    position: {
      x: mix(from.position.x, to.position.x),
      y: mix(from.position.y, to.position.y),
      z: mix(from.position.z, to.position.z),
    },
    rotation: { x: x / length, y: y / length, z: z / length, w: w / length },
  });
};

interface Way {
  /** The solid parts of the car as it stands. */
  readonly standing: readonly PosedPart[];
  readonly from: RigidPose;
  /** How many steps the way is tried in, and the parts that move posed at each, the first being `from`. */
  readonly steps: number;
  readonly at: (step: number) => readonly PosedPart[];
}

const stepsOf = (sources: readonly ConvexSource[], from: RigidPose, to: RigidPose): number => {
  let farthest = 0;
  for (const { vertices } of sources) {
    for (const vertex of vertices) {
      const [a, b] = [applyPose(from, vertex), applyPose(to, vertex)];
      farthest = Math.max(farthest, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
  }
  return Math.max(1, Math.ceil(farthest / SWEEP_STEP));
};

/**
 * A cell the bounds of some parts reach into, with those parts and, once it was found solid, whether any is deep in it.
 */
interface Reached {
  readonly cell: Vec3;
  readonly parts: PosedPart[];
  deep: boolean | undefined;
}

/**
 * The cells each list of parts reaches, which follows from the shapes alone, so is worked out once for a list asked
 * again, and the world is asked about each cell once rather than once for every part over it.
 */
const reachedBy = new WeakMap<readonly PosedPart[], readonly Reached[]>();

const cellsReached = (parts: readonly PosedPart[], blockSize: number): readonly Reached[] => {
  let reached = reachedBy.get(parts);
  if (!reached) {
    const byCell = new Map<string, Reached>();
    for (const part of parts) {
      for (const cell of cellsDeepIn(part.bounds, blockSize)) {
        const key = cell.join();
        const known = byCell.get(key);
        if (known) {
          known.parts.push(part);
        } else {
          byCell.set(key, { cell, parts: [part], deep: undefined });
        }
      }
    }
    reached = [...byCell.values()];
    reachedBy.set(parts, reached);
  }
  return reached;
};

/** The solid cells the parts reach into. */
function* solidCells(parts: readonly PosedPart[], solid: SolidAt, blockSize: number): Generator<Vec3> {
  for (const reached of cellsReached(parts, blockSize)) {
    const { cell } = reached;
    if (!solid(...cell)) {
      continue;
    }
    reached.deep ??= reached.parts.some((part) => boxWithin(cellBox(cell, blockSize), part.piece(), -TOUCHING));
    if (reached.deep) {
      yield cell;
    }
  }
}

/**
 * The cells the bounds reach more than `TOUCHING` into along every axis: a part is never deeper in a cell than its
 * bounds are.
 */
function* cellsDeepIn({ min, max }: ModelBox, blockSize: number): Generator<Vec3> {
  if (([0, 1, 2] as const).some((axis) => max[axis] - min[axis] <= TOUCHING)) {
    return;
  }
  const first = (axis: 0 | 1 | 2) => Math.floor((min[axis] + TOUCHING) / blockSize);
  const end = (axis: 0 | 1 | 2) => Math.ceil((max[axis] - TOUCHING) / blockSize);
  for (let x = first(0); x < end(0); x++) {
    for (let y = first(1); y < end(1); y++) {
      for (let z = first(2); z < end(2); z++) {
        yield [x, y, z];
      }
    }
  }
}

/** Whether a body is in the parts, or with `standingOn` also just on top of them. */
const meets = (
  body: Body,
  parts: readonly PosedPart[],
  { standingOn, blockSize }: { standingOn: boolean; blockSize: number },
): boolean => {
  const [x, y, z] = body.pos;
  const at = (stood: Body): boolean => {
    const box = bodyBounds(stood, blockSize);
    const near = parts.filter(({ bounds }) => overlaps(bounds, box));
    return (
      near.length > 0 &&
      bodyOverlapsPieces(
        stood,
        near.map(({ piece }) => piece()),
        blockSize,
      )
    );
  };
  return at(body) || (standingOn && at({ ...body, pos: [x, y - ON_IT / blockSize, z] }));
};

/** Whether a ramp stands in one of the parts, at any height: what is in a car is not ground it rests on. */
const rampIn = (parts: readonly PosedPart[], slopes: SlopeAt, blockSize: number): boolean =>
  parts.some((part) =>
    [...cellsUnder(part, blockSize)].some((cell) => {
      const slope = slopes(...cell);
      return slope !== undefined && rampStandsIn(part.piece(), cell, slope, { blockSize, deeper: TOUCHING });
    }),
  );

/**
 * Whether another build is in one of the parts: asked of the box around them all first, as most have none near. The box
 * is asked with no tolerance, since a part can be thinner than `TOUCHING` along one of the box's axes and still be
 * deeper in a turned build than that along its own.
 */
export const otherBuildIn = (
  parts: readonly PosedPart[],
  around: Pick<SettleSurroundings, 'otherBuildOverlaps'>,
  vehicleId: number,
): boolean =>
  parts.length > 0 &&
  around.otherBuildOverlaps(convexPiece(boxSource(enclosing(parts))), vehicleId, 0) &&
  parts.some(({ piece }) => around.otherBuildOverlaps(piece(), vehicleId, -TOUCHING));

/** How pieces of build `vehicleId` are looked at: which solid cells let them by, and whether ramps count. */
interface Look {
  readonly vehicleId: number;
  readonly blockSize: number;
  readonly passes: (cell: Vec3) => boolean;
  readonly ramps: boolean;
}

/** A refusal for what is in the way. */
type Stopped = Required<Pick<Settling, 'refusal'>>;

const somebodyIn = (registry: Registry, who: 'player' | 'other'): Stopped => ({
  refusal: actionText(registry).vehicleParts.inTheWay[who],
});

/**
 * The refusal for a body standing in `boxes`, given in the build's own frame: room marked out on a floor has nothing to
 * collide with, so nothing else keeps it off somebody. Nobody may sit aboard either, since a seated body is left out of
 * the bodies met.
 */
export const somebodyInRoom = (
  { registry, vehicles }: Inventory,
  { player, others, seatedIn }: Pick<SettleSurroundings, 'player' | 'others' | 'seatedIn'>,
  { vehicleId, blockSize, boxes }: { vehicleId: number; blockSize: number; boxes: readonly ModelBox[] },
): string | undefined => {
  if (seatedIn() === vehicleId) {
    return somebodyIn(registry, 'player').refusal;
  }
  const pose = buildFramePose(vehicles, blockSize, vehicleId);
  const pieces = boxes.map((box) => convexPiece(transformSource(boxSource(box), (corner) => applyPose(pose, corner))));
  const body = bodyInTheWay((standing) => bodyOverlapsPieces(standing, pieces, blockSize), player(), others());
  return body && somebodyIn(registry, body).refusal;
};

/** Who or what the pieces would be in, in the player's words. */
const foundIn = (
  registry: Registry,
  around: SettleSurroundings,
  parts: readonly PosedPart[],
  { vehicleId, blockSize, passes, ramps }: Look,
): Stopped | undefined => {
  const body = bodyInTheWay(
    (standing) => meets(standing, parts, { standingOn: false, blockSize }),
    around.player(),
    around.others(),
  );
  if (body) {
    return somebodyIn(registry, body);
  }
  const blocked =
    otherBuildIn(parts, around, vehicleId) ||
    [...solidCells(parts, around.solid, blockSize)].some((cell) => !passes(cell)) ||
    (ramps && rampIn(parts, around.slopes, blockSize));
  return blocked ? { refusal: actionText(registry).vehicleParts.inTheWay.other } : undefined;
};

const NOTHING_PASSES = (): boolean => false;

/** Who or what is on the car as it stands, in the space it moves through, or in it where it ends. */
const inTheWay = (
  registry: Registry,
  around: SettleSurroundings,
  way: Way,
  { vehicleId, blockSize }: { vehicleId: number; blockSize: number },
): Stopped | undefined => {
  const { standing } = way;
  const on = bodyInTheWay(
    (body) => meets(body, standing, { standingOn: true, blockSize }),
    around.player(),
    around.others(),
  );
  if (on) {
    return somebodyIn(registry, on);
  }
  // Ground the car or its incoming tyre is in where it starts, as a bare hub on the earth, is left on the way and
  // never ended in.
  const left = new Set(
    [standing, way.at(0)]
      .flatMap((parts) => [...solidCells(parts, around.solid, blockSize)])
      .filter((cell) => around.terrain(...cell))
      .map((cell) => cell.join()),
  );
  for (let step = 0; step <= way.steps; step++) {
    const end = step === way.steps;
    const passes = end ? NOTHING_PASSES : (cell: Vec3) => left.has(cell.join());
    const found = foundIn(registry, around, way.at(step), { vehicleId, blockSize, passes, ramps: end });
    if (found) {
      return found;
    }
  }
  return undefined;
};

/**
 * The origin, in blocks, a factory build comes to stand at on the floor it is parked on: its own while anything rolls,
 * and else down or up until its lowest solid point meets the floor. A factory build stands level and the floor is flat,
 * so that is the whole of what `restingFrame` would do, which costs a loading frame too much for a site full of wrecks.
 * Parts stand as `vehicle` has them, so one its placement stands open rests on the floor rather than sinking into it.
 */
export const restedOrigin = (registry: Registry, vehicle: VehicleInstance, blockSize: number): Vec3 => {
  if (wheelsOf(registry, vehicle.fittings).length > 0) {
    return vehicle.origin;
  }
  const parts = posedParts(solidsOf(registry, vehicle)(vehicle.fittings), placedPose(vehicle, blockSize));
  const lowest = Math.min(...parts.map(({ bounds }) => bounds.min[1]));
  const [x, y, z] = vehicle.origin;
  return [x, y + (y * blockSize - lowest) / blockSize, z];
};

interface Job {
  readonly vehicleId: number;
  readonly after: Fittings;
  readonly blockSize: number;
  /** What moves the part plans where things lie next, so it is not planned here as well. */
  readonly laidByTransfer?: boolean | undefined;
}

/**
 * Why a part may not go at a place the factory left empty: somebody, another build, the ground or furniture is in the
 * room it would take, a pile lies there or on it, or kit stowed on the car hangs into it. A factory place is the room
 * of the part that was there, so only these are asked. An answer about piles is `laid` where it holds only for the
 * spare that was asked about: a refusal, as another may be the pile's only thing, and a pass the spare got for being
 * what lies there.
 */
const emptyPlaceRefusal = (
  inventory: Inventory,
  around: SettleSurroundings,
  { vehicleId, after, blockSize }: Job,
  kept: KeptGeometry,
): Settling | undefined => {
  const { registry, vehicles } = inventory;
  const vehicle = vehicles.get(vehicleId)!;
  const empty = emptyPlaces(registry, vehicle.blueprint);
  const added = after.filter(({ id }) => empty.has(id) && !vehicle.fittings.some((fitting) => fitting.id === id));
  if (added.length === 0) {
    return undefined;
  }
  const solids = solidsOf(registry, vehicle, (key, make) => kept.get(vehicles, vehicleId, key, make));
  const parts = posedParts(solids(after, added), buildFramePose(vehicles, blockSize, vehicleId));
  const found = foundIn(registry, around, parts, {
    vehicleId,
    blockSize,
    passes: NOTHING_PASSES,
    ramps: true,
  });
  if (found) {
    return found;
  }
  const occupied = { refusal: actionText(registry).vehicleParts.inTheWay.other };
  if (kitReaches(registry, after, added)) {
    return occupied;
  }
  // A pile on the car lies in the cell above the part it rests on, so the cell over each box is looked in too.
  const cells = parts.map(({ bounds }) => ({
    low: bounds.min.map((value) => Math.floor(value / blockSize)),
    high: bounds.max.map((value, axis) => Math.ceil(value / blockSize) + (axis === 1 ? 1 : 0)),
  }));
  const piles = pilesWhere(inventory, (...at) =>
    cells.some(({ low, high }) => at.every((value, axis) => value >= low[axis]! && value < high[axis]!)),
  );
  // The spare itself leaves its pile as it is fitted.
  const spares = new Set(added.map(({ item }) => item.uid));
  const lying = piles.flatMap(({ items }) => items.map(({ item }) => item.uid));
  if (lying.some((uid) => !spares.has(uid))) {
    return { ...occupied, laid: true };
  }
  return lying.length > 0 ? { laid: true } : undefined;
};

/** Whether kit stowed on a fitting that stays hangs into the room one of `added` would take, in the vehicle frame. */
const kitReaches = (registry: Registry, after: Fittings, added: Fittings): boolean => {
  const room = added.flatMap(
    ({ item, ...placement }) => placeFitting(registry, { ...placement, part: item.type }).collision,
  );
  return after
    .filter((fitting) => !added.includes(fitting))
    .flatMap((fitting) => stowedBodies(registry, fitting).flatMap(({ collision }) => collision))
    .some((kit) => room.some((box) => overlaps(kit, box, TOUCHING)));
};

/**
 * How a job that leaves build `vehicleId` with `after` for fittings moves it, or why it may not. `kept` carries the
 * job's shapes on to the next judgement.
 */
export const planSettling = (
  inventory: Inventory,
  around: SettleSurroundings,
  job: Job,
  kept = new KeptGeometry(),
): Settling => {
  const settling = movementOf(inventory, around, job, kept);
  if (settling.refusal !== undefined) {
    return settling;
  }
  const filled = emptyPlaceRefusal(inventory, around, job, kept);
  if (filled?.refusal !== undefined) {
    return filled;
  }
  const passed = { ...settling, ...filled };
  if (job.laidByTransfer) {
    return passed;
  }
  const { plan, spareInWay } = planLaying(
    {
      inventory,
      solid: around.solid,
      floorY: around.floorY,
      blockSize: job.blockSize,
      feet: inventory.dropFeet(),
      reachable: (pos) => inventory.canReach(pos),
    },
    { ...job, carried: settling.carried, keepClear: settling.keepClear },
    kept,
  );
  if (typeof plan === 'string') {
    return { refusal: plan, laid: true };
  }
  return spareInWay || plan.length > 0 ? { ...passed, laid: true } : passed;
};

/** A resting pose and what was read of the world to find it. */
interface Rested {
  readonly pose: RigidPose | Unheld;
  readonly stillReads: (around: SettleSurroundings) => boolean;
}

const restedOn = (
  build: LieBuild,
  frame: RigidPose,
  around: SettleSurroundings,
  { blockSize, onlyRaise }: { blockSize: number; onlyRaise: boolean },
): Rested => {
  const heights: [...Parameters<GroundAt>, number | undefined][] = [];
  const columns: [number, number, boolean][] = [];
  const loadedAt = (now: SettleSurroundings, x: number, z: number) =>
    now.loaded(Math.floor(x / blockSize), Math.floor(z / blockSize));
  const pose = restingFrame(build, frame, {
    ground: (x, z, high, low) => {
      const found = around.ground(x, z, high, low);
      heights.push([x, z, high, low, found]);
      return found;
    },
    blockSize,
    onlyRaise,
    loaded: (x, z) => {
      const loaded = loadedAt(around, x, z);
      columns.push([x, z, loaded]);
      return loaded;
    },
  });
  return {
    pose,
    stillReads: (now) =>
      columns.every(([x, z, loaded]) => loadedAt(now, x, z) === loaded) &&
      heights.every(([x, z, high, low, found]) => Object.is(now.ground(x, z, high, low), found)),
  };
};

/** What the job does to the car itself, or why it may not move. */
const movementOf = (
  inventory: Inventory,
  around: SettleSurroundings,
  { vehicleId, after, blockSize }: Job,
  kept: KeptGeometry,
): Settling => {
  const { registry, vehicles } = inventory;
  const vehicle = vehicles.get(vehicleId)!;
  const [had, has] = [wheelsOf(registry, vehicle.fittings).length, wheelsOf(registry, after).length];
  const hubs = hubsOf(registry, vehicle, after);
  // A wheel taken off is laid clear of the car as it will lie without any, so it is not in the way of the last one.
  const bare = after.filter(({ item }) => !rolls(registry, item.type));
  if (hubs.length === 0 || after.length === 0 || (has === had && has > 0)) {
    return {};
  }
  const taking = has < had;
  const lies = has === 0 || taking;
  const keep: Keep = (key, make) => kept.get(vehicles, vehicleId, key, make);
  const solids = solidsOf(registry, vehicle, keep);
  const moving = taking ? bare : after;
  const sources = solids(moving);
  const frame = keep('frame', () => buildFramePose(vehicles, blockSize, vehicleId));
  const standingKey = shapeKey(registry, vehicle.fittings);
  const movingKey = shapeKey(registry, moving);
  const tried: Tried = {
    keep,
    vehicleId,
    blockSize,
    frame,
    standingKey,
    movingKey,
    standing: keep(`standing:${standingKey}`, () => posedParts(solids(vehicle.fittings), frame)),
    sources,
    incoming: keep(`incoming:${shapeKey(registry, after)}`, () =>
      posedParts(solids(after, incomingWheels(registry, vehicle, after)), frame),
    ),
    hubs,
    onWheels: had > 0 && !taking,
    resting: () => {
      const bearing = lies ? moving : wheelsOf(registry, after);
      const entry = keep<{ rested?: Rested }>(
        `rest:${lies}:${shapeKey(registry, bearing)}:${JSON.stringify(hubs)}`,
        () => ({}),
      );
      if (!entry.rested?.stillReads(around)) {
        const solid = lies ? sources : solids(after, bearing);
        entry.rested = restedOn({ solid, hubs }, frame, around, { blockSize, onlyRaise: !lies });
      }
      return entry.rested.pose;
    },
  };
  // A car with a wheel left stays as it stands. Where its part may not lie is worked out only as the part is laid.
  if (taking && has > 0) {
    let cells: Cells | undefined;
    return {
      keepClear: (x, y, z) => {
        cells ??= coveredAt(
          tried,
          poseOf(tried.resting()),
          keep(`under:${standingKey}`, () => coveredNow(tried)),
        );
        return cells.has(`${x},${y},${z}`);
      },
    };
  }
  return movedTo(inventory, around, tried);
};

type Cells = ReadonlyMap<string, Vec3>;

const poseOf = (resting: RigidPose | Unheld): RigidPose | undefined =>
  typeof resting === 'string' ? undefined : resting;

/** A car a job would move, and what it is moved with. */
interface Tried {
  readonly keep: Keep;
  readonly vehicleId: number;
  readonly blockSize: number;
  readonly frame: RigidPose;
  /** What the shapes of the car as it stands, and as it will move, follow from. */
  readonly standingKey: string;
  readonly movingKey: string;
  /** The solid parts of the car as it stands, and as it will move. */
  readonly standing: readonly PosedPart[];
  readonly sources: readonly ConvexSource[];
  /** The wheels the job puts on, as the car stands, and where every wheel sits or can sit. */
  readonly incoming: readonly PosedPart[];
  readonly hubs: readonly Readonly<Vec3>[];
  /** It takes a wheel while it already stands on one. */
  readonly onWheels: boolean;
  readonly resting: () => RigidPose | Unheld;
}

/** The cells on and under the car as it stands, which `occupied` claims. */
const coveredNow = ({ standing, blockSize }: Tried, occupied: readonly Readonly<Vec3>[] = []): Cells => {
  const cells = new Map<string, Vec3>();
  shadowOf(standing, blockSize, cells, occupied);
  return cells;
};

/** The parts that move, posed at `pose`. */
const movingAt = ({ keep, movingKey, sources }: Tried, pose: RigidPose): readonly PosedPart[] =>
  keep(`posed:${movingKey}:${JSON.stringify(pose)}`, () => posedParts(sources, pose));

/** `now` and the cells on and under the car as it will lie at `next`. */
const coveredAt = (tried: Tried, next: RigidPose | undefined, now: Cells): Cells => {
  const cells = new Map(now);
  if (next) {
    shadowOf(movingAt(tried, next), tried.blockSize, cells);
  }
  return cells;
};

/** The way from where the car stands to `next`, each step's parts posed only once the way is tried that far. */
const wayTo = (tried: Tried, next: RigidPose): Way => {
  const { keep, frame, sources, standing } = tried;
  const posed = keep(`way:${tried.movingKey}:${JSON.stringify(next)}`, () => ({
    steps: stepsOf(sources, frame, next),
    parts: [] as (readonly PosedPart[])[],
  }));
  return {
    standing,
    from: frame,
    steps: posed.steps,
    at: (step) => {
      posed.parts[step] ??=
        step === posed.steps ? movingAt(tried, next) : posedParts(sources, between(frame, next, step / posed.steps));
      return posed.parts[step]!;
    },
  };
};

/** Why an incoming wheel may not go on a car that stays where it is. */
const closingRefusal = (
  registry: Registry,
  around: SettleSurroundings,
  { incoming, vehicleId, blockSize }: Tried,
  look: Pick<Look, 'passes' | 'ramps'>,
): Settling => foundIn(registry, around, incoming, { vehicleId, blockSize, ...look }) ?? {};

const movedTo = (inventory: Inventory, around: SettleSurroundings, tried: Tried): Settling => {
  const { registry, vehicles } = inventory;
  const { keep, vehicleId, blockSize, frame } = tried;
  const unheld = { refusal: coreMessage(registry, 'carGroundWontHold') };
  const published = (columns: Iterable<Readonly<Vec3>>) => [...columns].every(([x, , z]) => around.loaded(x, z));
  const occupied = VehicleOccupancy.of(registry, vehicles, blockSize).cellsOf(vehicleId);
  const hubCells = tried.hubs.map((hub) => applyPose(frame, hub).map((at) => Math.floor(at / blockSize)) as Vec3);
  const now = keep(`stood:${tried.standingKey}`, () => coveredNow(tried, occupied));
  if (!(published(now.values()) && published(hubCells))) {
    return unheld;
  }
  const next = tried.resting();
  if (typeof next === 'string') {
    // A car already on a wheel is held as it is where a hub hangs over a hole, and its tyre may go into the earth.
    if (!(tried.onWheels && next === 'noGround')) {
      return unheld;
    }
    return closingRefusal(registry, around, tried, { passes: (cell) => around.terrain(...cell), ramps: false });
  }
  const cells = keep(`lies:${tried.standingKey}:${tried.movingKey}:${JSON.stringify(next)}`, () =>
    coveredAt(tried, next, now),
  );
  if (!published(cells.values())) {
    return unheld;
  }
  const keepClear: SolidAt = (x, y, z) => cells.has(`${x},${y},${z}`);
  // By value: a kept rest may hold the frame as it was built before the store dropped it.
  if (samePose(next, frame)) {
    const closing = closingRefusal(registry, around, tried, { passes: NOTHING_PASSES, ramps: true });
    return closing.refusal ? closing : { keepClear };
  }
  if (around.seatedIn() === vehicleId) {
    return somebodyIn(registry, 'player');
  }
  const stopped = inTheWay(registry, around, wayTo(tried, next), { vehicleId, blockSize });
  if (stopped) {
    return stopped;
  }
  const moved = composePoses(next, invertPose(frame));
  return { carried: composePoses(moved, vehicles.carried(vehicleId)?.pose ?? IDENTITY_POSE), keepClear };
};
