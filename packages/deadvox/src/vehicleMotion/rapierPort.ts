/**
 * The motion owner's port on a Rapier world: one moving car made of envelopes over terrain colliders that follow it,
 * among fixed colliders for what stands in its window, driven by a contact model. A step is a function of the world,
 * the car and the input alone, and a save takes the solver's own bytes, so a restored drive goes on as the one it
 * was taken from.
 */

import type { Registry } from '@skelly/engine/content';
import { PHYSICS_RATE } from '@skelly/engine/session';
import {
  type BodyPose,
  envelopesOf,
  type MotionStep,
  type MotionStepRequest,
  type MovingBuild,
  type ObstacleReach,
  type ObstacleSource,
  type Powertrain,
  type VehicleEnvelope,
  type VehicleInstance,
  type VehicleMotionPort,
  type Velocity,
} from '@skelly/engine/vehicles';
import { toChunk } from '@skelly/engine/world';
import { carBodyDesc } from './carBody.ts';
import { carHull } from './carHulls.ts';
import {
  BUILD_GROUPS,
  CAR_GROUPS,
  FIXTURE_GROUPS,
  meetsNothing,
  membershipsOf,
  TERRAIN_GROUPS,
  WALL_GROUPS,
} from './collisionGroups.ts';
import {
  type ContactContext,
  type ContactModel,
  type ContactState,
  type MotionApi,
  type MotionBody,
  type MotionWorld,
  STEP_SECONDS,
} from './contactModel.ts';
import type { NamedContactModel } from './contactModels.ts';
import {
  deepens,
  descOf,
  ObstacleColliders,
  type ObstacleCounts,
  placed,
  type ReshapedHull,
  type SavedObstacle,
} from './obstacleColliders.ts';
import { createRaycastModel } from './raycastModel.ts';
import {
  DEFAULT_REACH,
  pieceKey,
  TerrainColliders,
  type TerrainState,
  TILE_BLOCKS,
  windowRange,
} from './terrainColliders.ts';
import {
  type BlockWindow,
  type PatchReach,
  patchOf,
  pieceColliders,
  readsOf,
  type TerrainSource,
} from './terrainSurfaces.ts';

type Vector = readonly [number, number, number];

/** Nothing to stop: no ground is watched. */
const NOT_WATCHING = (): void => undefined;

/**
 * The solver's distance unit, chosen before each step from the body's speed alone. Rapier scales both how fast it pushes
 * a car out of what it overlaps and how fast any body may move (400 units a second) with the unit, and no one value
 * serves both: gentle easing needs a small one, the fastest builds a large one. The two never matter at once, so a car
 * slower than `fromSpeed` m/s gets `slow`, whose limit is far above that speed, and a faster one `fast`. A car that
 * falls faster than the `fast` limit is held to it.
 *
 * @internal Exported for tests.
 */
export interface SolverUnits {
  readonly slow: number;
  readonly fast: number;
  readonly fromSpeed: number;
}

/** @internal Exported for tests. */
export const SOLVER_UNITS: SolverUnits = { slow: 0.1, fast: 0.22, fromSpeed: 20 };
/** Rapier lets no body move faster than this many of its length units a second. */
const SPEED_LIMIT_UNITS = 400;

/**
 * How far from its body's origin the car can touch or stand on a thing: its furthest corner, and the wheel below it that
 * an envelope leaves out.
 */
const reachOf = (envelopes: readonly VehicleEnvelope[], { wheels }: MovingBuild['car']): number =>
  Math.sqrt(Math.max(...envelopes.flatMap(({ points }) => points.map(([x, y, z]) => x * x + y * y + z * z)))) +
  Math.max(0, ...wheels.map(({ rollingRadiusMetres }) => rollingRadiusMetres));

/**
 * Where a build's solid shape comes from: content, or, for a test's made-up car that no content describes, the caller.
 */
type ShapeSource =
  | { readonly registry: Registry; readonly envelopes?: never }
  | { readonly registry?: never; readonly envelopes: (build: MovingBuild) => readonly VehicleEnvelope[] };

export type RapierPortOptions = ShapeSource & {
  readonly api: MotionApi;
  readonly source: TerrainSource;
  /** The downward acceleration content states; see `worldGravity`. */
  readonly gravity: number;
  readonly reach?: PatchReach;
  /**
   * How the car meets the ground; the game's is the default. Handed in rather than looked up by name, because another
   * model's imports would join the simulation's sources, which its fingerprint keeps free of presentation libraries.
   */
  readonly contactModel?: NamedContactModel;
  /** @internal For tests, which hold the choice against the solver's own unit. */
  readonly units?: SolverUnits;
};

/** What the port gives a save: the solver's bytes and everything beside them that the next step reads. @internal Exported for tests. */
export interface RapierPortState {
  /** The car body's handle in the solver's snapshot. */
  readonly body: number;
  readonly solver: string;
  /** The car's colliders, in the order of its envelopes. */
  readonly colliders: readonly number[];
  readonly terrain: TerrainState;
  /** The fixed colliders of what stood in the car's window, ordered by key. */
  readonly obstacles: readonly SavedObstacle[];
  readonly contact: ContactState;
  readonly bearing: boolean;
}

/** A moving car as the port holds it between steps. */
interface Active {
  build: MovingBuild;
  envelopes: readonly VehicleEnvelope[];
  readonly context: Omit<ContactContext, 'powertrain'> & { powertrain: Powertrain | undefined };
  world: MotionWorld;
  body: MotionBody;
  colliders: number[];
  readonly source: ObstacleSource;
  obstacles: ObstacleColliders;
  /** How far from the body's origin the car reaches, in metres. */
  reachMetres: number;
  contact: ContactModel;
  /** None between a restore and the first step, when the ground the save read may not be published yet. */
  terrain: TerrainColliders | undefined;
  /** The colliders' saved state while `terrain` is not yet made, and the edits landed since. */
  saved: TerrainState | undefined;
  edits: BlockWindow[];
  unwatch: () => void;
  bearing: boolean;
}

const BASE64_CHUNK = 0x80_00;

/** Base64 as newer engines build it in, which the ES2023 library types do not declare. */
type Base64Bytes = Uint8Array & { readonly toBase64?: () => string };
type Base64Constructor = Uint8ArrayConstructor & { readonly fromBase64?: (text: string) => Uint8Array };

// The solver's bytes run to megabytes and are encoded on the frame that saves, so the engine's own codec where it has
// one, and otherwise `apply`, which is several times faster here than spreading each chunk into arguments.
const toBase64 = (bytes: Base64Bytes): string => {
  if (bytes.toBase64) {
    return bytes.toBase64();
  }
  let text = '';
  for (let at = 0; at < bytes.length; at += BASE64_CHUNK) {
    text += String.fromCharCode.apply(null, bytes.subarray(at, at + BASE64_CHUNK) as unknown as number[]);
  }
  return btoa(text);
};

const fromBase64 = (text: string): Uint8Array => {
  const native = (Uint8Array as Base64Constructor).fromBase64;
  if (native) {
    return native(text);
  }
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) {
    bytes[at] = binary.charCodeAt(at);
  }
  return bytes;
};

const speedOf = ({ x, y, z }: Velocity): number => Math.sqrt(x * x + y * y + z * z);

const overlaps = (a: BlockWindow, b: BlockWindow): boolean =>
  [0, 1, 2].every((axis) => a.min[axis]! < b.max[axis]! && b.min[axis]! < a.max[axis]!);

/** The port, and what a test reads of it beyond the port's contract. */
export interface RapierPort extends VehicleMotionPort {
  /** The solver world of the moving car. */
  readonly world: () => MotionWorld | undefined;
  /** The moving car's colliders by the envelope each covers. */
  readonly envelopes: () => readonly (VehicleEnvelope & { readonly collider: number })[];
  /** What the obstacle colliders cost, or nothing without a moving car. */
  readonly obstacleCounts: () => ObstacleCounts | undefined;
  /** The handles of the obstacle colliders, in the save's order. */
  readonly obstacleHandles: () => readonly number[];
}

/**
 * Whether `world` holds what `saved` names, each obstacle and collider named once, a collider by its own handle and
 * doing the work it is named for, and a wall named where, and only where, colliders meet nothing for it.
 */
const holdsNamed = (api: Pick<MotionApi, 'ShapeType'>, world: MotionWorld, saved: RapierPortState): boolean => {
  const { obstacles } = saved;
  const roles: (readonly [readonly number[], readonly number[]])[] = [
    [saved.colliders, [CAR_GROUPS]],
    [[saved.terrain.voxels, ...saved.terrain.pieces.flatMap((piece) => piece.colliders)], [TERRAIN_GROUPS]],
    [obstacles.flatMap((obstacle) => obstacle.colliders), [BUILD_GROUPS, FIXTURE_GROUPS]],
    [obstacles.flatMap(({ wall }) => (wall === null ? [] : [wall])), [WALL_GROUPS]],
  ];
  // A lookup reads only part of a handle, so what it finds must answer to the whole of it.
  const does = (handle: number, work: readonly number[]): boolean => {
    const collider = world.getCollider(handle);
    return (
      collider?.handle === handle &&
      work.some((groups) => membershipsOf(groups) === membershipsOf(collider.collisionGroups()))
    );
  };
  const named = roles.flatMap(([handles]) => handles);
  const body = world.getRigidBody(saved.body);
  const car = new Set(saved.colliders);
  return (
    body?.handle === saved.body &&
    new Set(named).size === named.length &&
    new Set(obstacles.map(({ key }) => key)).size === obstacles.length &&
    roles.every(([handles, work]) => handles.every((handle) => does(handle, work))) &&
    obstacles.every(
      ({ colliders, wall }) =>
        (wall !== null) === colliders.some((handle) => meetsNothing(world.getCollider(handle).collisionGroups())),
    ) &&
    // The ground's voxels are edited as such, which no piece's collider takes.
    world.getCollider(saved.terrain.voxels).shapeType() === api.ShapeType.Voxels &&
    body.numColliders() === car.size &&
    Array.from({ length: car.size }, (_, index) => body.collider(index).handle).every((handle) => car.has(handle))
  );
};

/** The chunk columns read by the pieces a car at `centre` needs, and by those filling `boxes`. */
export const groundColumns = (
  source: TerrainSource,
  centre: BodyPose['position'],
  reach: PatchReach,
  boxes: readonly BlockWindow[] = [],
): (readonly [number, number])[] => {
  const { min, max } = windowRange(source, centre, reach);
  const window: BlockWindow = {
    min: [min[0] * TILE_BLOCKS, Math.max(source.minBlockY, min[1] * TILE_BLOCKS), min[2] * TILE_BLOCKS],
    max: [max[0] * TILE_BLOCKS, max[1] * TILE_BLOCKS, max[2] * TILE_BLOCKS],
  };
  const columns = new Map<string, readonly [number, number]>();
  for (const box of [window, ...boxes]) {
    const read = readsOf(box);
    for (let cz = toChunk(read.min[2]); cz <= toChunk(read.max[2] - 1); cz++) {
      for (let cx = toChunk(read.min[0]); cx <= toChunk(read.max[0] - 1); cx++) {
        columns.set(`${cx},${cz}`, [cx, cz]);
      }
    }
  }
  return [...columns.values()];
};

export const createRapierPort = (options: RapierPortOptions): RapierPort => {
  const { api, source, gravity, reach = DEFAULT_REACH, units = SOLVER_UNITS } = options;
  const model = options.contactModel ?? { name: 'raycast', create: createRaycastModel };
  const shapeOf = (build: MovingBuild): readonly VehicleEnvelope[] =>
    options.envelopes ? options.envelopes(build) : envelopesOf(options.registry, build.vehicle, build.car);
  let active: Active | undefined;
  /** The solver's own settings, which a restored world no longer holds, read from the first world made. */
  let stock: { readonly unit: number; readonly allowed: number; readonly prediction: number } | undefined;

  const required = (): Active => {
    if (!active) {
      throw new Error('No car is moving');
    }
    return active;
  };

  const newWorld = (): MotionWorld => {
    const world = new api.World({ x: 0, y: -gravity, z: 0 });
    world.timestep = STEP_SECONDS;
    const { lengthUnit, normalizedAllowedLinearError, normalizedPredictionDistance } = world.integrationParameters;
    stock ??= { unit: lengthUnit, allowed: normalizedAllowedLinearError, prediction: normalizedPredictionDistance };
    return world;
  };

  /** Sets the unit for the next step. */
  const measureIn = (world: MotionWorld, unit: number): void => {
    const parameters = world.integrationParameters;
    // The allowed error and the prediction distance are stated in length units, so scale them back to their metres.
    const scale = stock!.unit / unit;
    parameters.lengthUnit = unit;
    parameters.normalizedAllowedLinearError = stock!.allowed * scale;
    parameters.normalizedPredictionDistance = stock!.prediction * scale;
  };

  const release = (): void => {
    if (!active) {
      return;
    }
    active.unwatch();
    active.terrain?.dispose();
    active.world.free();
    active = undefined;
  };

  const contactOf = (context: Active['context']): ContactModel => model.create(context);

  const contextOf = (world: MotionWorld, body: MotionBody, build: MovingBuild): Active['context'] => ({
    api,
    world,
    body,
    car: build.car,
    gravity,
    powertrain: undefined,
    groundKnownAt: (point) => active?.terrain?.covers(point) ?? false,
  });

  const obstaclesOf = (
    world: MotionWorld,
    obstacles: ObstacleSource,
    build: MovingBuild,
    saved?: readonly SavedObstacle[],
  ): ObstacleColliders => new ObstacleColliders({ api, world, source: obstacles, moving: build.vehicleId }, saved);

  const activate = (build: MovingBuild, pose: BodyPose, obstacles: ObstacleSource): void => {
    release();
    const world = newWorld();
    try {
      const body = world.createRigidBody(carBodyDesc(api, build.car, pose).setCcdEnabled(true).setCanSleep(false));
      const envelopes = shapeOf(build);
      const colliders = envelopes.map((envelope) => {
        const hull = carHull(api, envelope);
        if (!hull) {
          const { fittingId, slot, part } = envelope;
          throw new Error(`Vehicle ${build.vehicleId} ${fittingId}/${slot ?? ''}/${part} has a flat shape`);
        }
        const desc = new api.ColliderDesc(hull).setDensity(0).setCollisionGroups(CAR_GROUPS);
        return world.createCollider(desc, body).handle;
      });
      const context = contextOf(world, body, build);
      active = {
        build,
        envelopes,
        context,
        world,
        body,
        colliders,
        source: obstacles,
        obstacles: obstaclesOf(world, obstacles, build),
        reachMetres: reachOf(envelopes, build.car),
        contact: contactOf(context),
        terrain: new TerrainColliders(api, world, source),
        saved: undefined,
        edits: [],
        unwatch: NOT_WATCHING,
        bearing: false,
      };
    } catch (error) {
      world.free();
      throw error;
    }
  };

  /** The saved pieces as they are now: those an edit since the restore reads are stale too. */
  const pendingTerrain = ({ saved, edits }: Active): TerrainState => {
    const stale = new Set(saved!.stale);
    for (const { box } of saved!.pieces) {
      if (edits.some((edit) => overlaps(edit, readsOf(box)))) {
        stale.add(pieceKey(box));
      }
    }
    return { ...saved!, stale: [...stale] };
  };

  const snapshot = (): RapierPortState => {
    const current = required();
    const { world, body, colliders, terrain, obstacles, contact, bearing } = current;
    return {
      body: body.handle,
      solver: toBase64(world.takeSnapshot()),
      colliders: [...colliders],
      terrain: terrain ? terrain.state() : pendingTerrain(current),
      obstacles: obstacles.state(),
      contact: contact.state(),
      bearing,
    };
  };

  /** The world `saved` holds, with everything it names there to be read; nothing is left of one that is refused. */
  const readWorld = (saved: RapierPortState): MotionWorld => {
    const world = api.World.restoreSnapshot(fromBase64(saved.solver)) as MotionWorld | null;
    if (!world) {
      throw new Error('The solver state of a moving vehicle cannot be read');
    }
    let refusal: string | undefined = 'The solver state of a moving vehicle does not hold what the save names';
    try {
      if (world.gravity.x !== 0 || world.gravity.y !== -gravity || world.gravity.z !== 0) {
        refusal = 'A moving vehicle was saved under another gravity';
      } else if (holdsNamed(api, world, saved)) {
        refusal = undefined;
      }
    } finally {
      if (refusal) {
        world.free();
      }
    }
    if (refusal) {
      throw new Error(refusal);
    }
    return world;
  };

  const restore = (state: unknown): void => {
    const current = required();
    const saved = state as RapierPortState;
    if (
      !(
        saved &&
        typeof saved.solver === 'string' &&
        saved.terrain &&
        saved.contact &&
        Array.isArray(saved.colliders) &&
        Array.isArray(saved.obstacles) &&
        saved.obstacles.every(
          (obstacle) =>
            Array.isArray(obstacle?.colliders) && (obstacle.wall === null || typeof obstacle.wall === 'number'),
        )
      )
    ) {
      throw new Error('A save of a moving vehicle does not hold the solver state');
    }
    if (saved.colliders.length !== current.envelopes.length) {
      throw new Error('A save of a moving vehicle holds another shape than the vehicle has');
    }
    const world = readWorld(saved);
    current.unwatch();
    current.terrain?.dispose();
    current.world.free();
    const body = world.getRigidBody(saved.body);
    current.world = world;
    current.body = body;
    current.colliders = [...saved.colliders];
    // What has changed since the save is found at the first step, since a saved obstacle names what it was made of.
    current.obstacles = obstaclesOf(world, current.source, current.build, saved.obstacles);
    const context = contextOf(world, body, current.build);
    Object.assign(current.context, context);
    current.contact = contactOf(current.context);
    current.contact.restore(saved.contact);
    current.bearing = saved.bearing;
    // The colliders are built at the first step; edits made until then stale the pieces they touch.
    current.terrain = undefined;
    current.saved = saved.terrain;
    current.edits = [];
    current.unwatch = source.watch((changed) => {
      current.edits.push(changed);
    });
  };

  /** The terrain colliders, made from the saved state at the first step after a restore. */
  const terrainOf = (current: Active): TerrainColliders => {
    if (current.terrain) {
      return current.terrain;
    }
    const pending = pendingTerrain(current);
    current.unwatch();
    current.unwatch = NOT_WATCHING;
    current.edits = [];
    current.saved = undefined;
    current.terrain = new TerrainColliders(api, current.world, source, pending);
    return current.terrain;
  };

  /** Whether a solid the car touches pushes it more up than sideways. */
  const pushedUp = ({ world, colliders }: Active): boolean => {
    let held = false;
    for (const handle of colliders) {
      const collider = world.getCollider(handle);
      world.contactPairsWith(collider, (other) => {
        world.contactPair(collider, other, (manifold, flipped) => {
          const normal = manifold.normal();
          // The normal runs from the first shape to the second, so the push on the car is against it.
          const sign = flipped ? 1 : -1;
          const up = sign * normal.y;
          if (up <= Math.sqrt(normal.x * normal.x + normal.z * normal.z)) {
            return;
          }
          for (let contact = 0; contact < manifold.numContacts(); contact++) {
            held ||= manifold.contactImpulse(contact) > 0;
          }
        });
      });
    }
    return held;
  };

  /**
   * Where obstacles are wanted about `centre`: furniture over the terrain window, which holds few boxes, and builds only
   * `beyond` the tile holding the centre, since a parked build is many hulls and a save holds each whole.
   */
  const obstacleWindow = (centre: BodyPose['position'], beyond: number): ObstacleReach => {
    const { min, max } = windowRange(source, centre, reach);
    const tile = TILE_BLOCKS * source.blockSize;
    const metres = (tiles: number) => tiles * tile;
    const [x, y, z] = [centre.x, centre.y, centre.z].map((value) => Math.floor(value / tile) * tile) as [
      number,
      number,
      number,
    ];
    return {
      pieces: {
        min: [metres(min[0]), metres(min[1]), metres(min[2])],
        max: [metres(max[0]), metres(max[1]), metres(max[2])],
      },
      builds: {
        min: [x - beyond, y - beyond, z - beyond],
        max: [x + tile + beyond, y + tile + beyond, z + tile + beyond],
      },
    };
  };

  const step = ({ input, powertrain, stepSimSeconds }: MotionStepRequest): MotionStep => {
    const current = required();
    if (Math.abs(stepSimSeconds - STEP_SECONDS) > 1e-12) {
      throw new Error(`The solver steps at ${PHYSICS_RATE} a second`);
    }
    const { world, body, contact } = current;
    current.context.powertrain = powertrain;
    const terrain = terrainOf(current);
    measureIn(world, speedOf(body.linvel()) < units.fromSpeed ? units.slow : units.fast);
    terrain.update({ centre: body.translation(), reach });
    // The window is asked before every step and no body goes further in one than the unit lets it, so a build further
    // off than that from where the car reaches is in the window before the car is at it.
    const beyond = current.reachMetres + SPEED_LIMIT_UNITS * units.fast * STEP_SECONDS;
    current.obstacles.update(obstacleWindow(body.translation(), beyond), () => ({
      car: current.colliders.map((handle) => world.getCollider(handle)),
      from: body.worldCom(),
      rotation: body.rotation(),
      span: 2 * current.reachMetres,
    }));
    // A collider joins the query structures at the next step, so a ray cast now would miss ground just built.
    if (terrain.settledNearCar) {
      contact.step(input);
      current.bearing = contact.bearing?.() ?? false;
    }
    world.step();
    terrain.stepped();
    const { x, y, z } = body.translation();
    const rotation = body.rotation();
    const { x: vx, y: vy, z: vz } = body.linvel();
    const reading = contact.driveReading?.();
    const roadSpeed = contact.roadSpeed?.();
    return {
      pose: { position: { x, y, z }, rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w } },
      velocity: { x: vx, y: vy, z: vz },
      heldUp: current.bearing || pushedUp(current),
      wheels: contact.wheelPoses(),
      ...(reading && { reading }),
      ...(roadSpeed === undefined ? {} : { roadSpeed }),
    };
  };

  /**
   * Whether a hull in `changed`, its corners at `corners` in the world, would go into the ground, its slopes, or what
   * stands about them. Read off the world itself, since the colliders about the car may not hold all of it yet.
   */
  const strikes = (current: Active, changed: readonly ReshapedHull[], corners: readonly Vector[]): boolean => {
    const axes = [0, 1, 2] as const;
    const min = axes.map((axis) => Math.min(...corners.map((corner) => corner[axis]))) as [number, number, number];
    const max = axes.map((axis) => Math.max(...corners.map((corner) => corner[axis]))) as [number, number, number];
    const s = source.blockSize;
    const patch = patchOf(source, {
      // A slope rises out of the block under the one it is in.
      min: [Math.floor(min[0] / s), Math.max(source.minBlockY, Math.floor(min[1] / s) - 1), Math.floor(min[2] / s)],
      max: [Math.floor(max[0] / s) + 1, Math.floor(max[1] / s) + 1, Math.floor(max[2] / s) + 1],
    });
    const solids = [...pieceColliders(api, patch)];
    for (let i = 0; i < patch.cells.length; i += 3) {
      const [x, y, z] = [0, 1, 2].map((axis) => (patch.cells[i + axis]! + 0.5) * s) as [number, number, number];
      solids.push(api.ColliderDesc.cuboid(s / 2, s / 2, s / 2).setTranslation(x, y, z));
    }
    const { obstacles } = current.source.near({ pieces: { min, max }, builds: { min, max } }, current.build.vehicleId);
    solids.push(...obstacles.flatMap(({ shapes }) => shapes.flatMap((shape) => descOf(api, shape) ?? [])));
    return changed.some((hull) => solids.some((solid) => deepens(hull, solid.shape, solid)));
  };

  /**
   * The hulls of `envelopes` that differ from the car's, each made before any collider takes one, with their corners in
   * the world; none where the solver cannot make one.
   */
  const reshapedHulls = (
    { world, body, colliders, envelopes: held }: Active,
    envelopes: readonly VehicleEnvelope[],
  ): { readonly changed: readonly ReshapedHull[]; readonly corners: readonly Vector[] } | undefined => {
    const changed: ReshapedHull[] = [];
    const corners: Vector[] = [];
    for (const [index, envelope] of envelopes.entries()) {
      if (JSON.stringify(envelope.points) !== JSON.stringify(held[index]!.points)) {
        const shape = carHull(api, envelope);
        if (!shape) {
          return undefined;
        }
        changed.push({ collider: world.getCollider(colliders[index]!), shape });
        corners.push(...envelope.points.map((point) => placed(body.translation(), body.rotation(), point)));
      }
    }
    return { changed, corners };
  };

  const reshape = (vehicleId: number, vehicle: VehicleInstance): 'inTheWay' | undefined => {
    const current = required();
    if (vehicleId !== current.build.vehicleId) {
      throw new Error(`Vehicle ${vehicleId} is not the one moving`);
    }
    const build = { ...current.build, vehicle };
    const envelopes = shapeOf(build);
    const named = ({ fittingId, slot, part }: VehicleEnvelope) => `${fittingId}/${slot ?? ''}/${part}`;
    if (envelopes.map(named).join() !== current.envelopes.map(named).join()) {
      throw new Error(`Vehicle ${vehicleId} would gain or lose a shape while it moves`);
    }
    const next = reshapedHulls(current, envelopes);
    if (!next) {
      return 'inTheWay';
    }
    const { changed, corners } = next;
    const car = current.colliders.map((handle) => current.world.getCollider(handle));
    if (changed.length > 0 && (strikes(current, changed, corners) || current.obstacles.walls(car, changed))) {
      return 'inTheWay';
    }
    for (const { collider, shape } of changed) {
      collider.setShape(shape);
    }
    current.build = build;
    current.envelopes = envelopes;
    current.reachMetres = reachOf(envelopes, build.car);
    return undefined;
  };

  const groundNeeded = (pose: BodyPose): readonly (readonly [number, number])[] =>
    groundColumns(
      source,
      pose.position,
      reach,
      active?.saved?.pieces.map(({ box }) => box),
    );

  return {
    contactModel: model.name,
    activate,
    step,
    reshape,
    refit: (car) => {
      const current = required();
      const { contact } = current;
      current.build = { ...current.build, car };
      Object.assign(current.context, { car, drawnSpins: contact.wheelPoses().map(({ spinRadians }) => spinRadians) });
      current.contact = contactOf(current.context);
      current.contact.restore(contact.state());
    },
    wheelSpeeds: () => required().contact.wheelSpeeds(),
    snapshot,
    restore,
    groundNeeded,
    release,
    world: () => active?.world,
    envelopes: () =>
      (active?.envelopes ?? []).map((envelope, index) => ({ ...envelope, collider: active!.colliders[index]! })),
    obstacleCounts: () => active?.obstacles.counts(),
    obstacleHandles: () => active?.obstacles.handles() ?? [],
  };
};
