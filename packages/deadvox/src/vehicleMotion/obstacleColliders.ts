/**
 * The solver's fixed colliders for what stands in a moving car's window: kept by the thing's key, so only what came,
 * went or changed is touched, in an order that is the keys' own.
 */

import { sinCosOf } from '@skelly/engine/math';
import { compareCodeUnits } from '@skelly/engine/packs';
import type { ObstacleReach, ObstacleShape, ObstacleSource, VehicleObstacle } from '@skelly/engine/vehicles';
import type { RapierApi } from '../core/rapier.ts';
import { BUILD_GROUPS, FIXTURE_GROUPS } from './collisionGroups.ts';
import type { MotionWorld } from './contactModel.ts';

type MotionCollider = ReturnType<MotionWorld['createCollider']>;

/** One obstacle as a save keeps it beside the solver's snapshot, which holds its colliders. */
export interface SavedObstacle {
  readonly key: string;
  readonly signature: string;
  readonly colliders: readonly number[];
  /** Which of `colliders` hold a stand-in rather than their shape's true size, in rising order. */
  readonly standingIn: readonly number[];
}

/** What the colliders cost, for tests to hold them to. */
export interface ObstacleCounts {
  readonly obstacles: number;
  readonly colliders: number;
  /** The pieces and builds looked at by the last query. */
  readonly examined: number;
  /** How many times the window was queried. */
  readonly queries: number;
}

/** The moving car's colliders, and where it is. */
export interface MovingCar {
  readonly car: readonly MotionCollider[];
  readonly from: { readonly x: number; readonly z: number };
  /** No two points of the car are further apart than this, in metres. */
  readonly span: number;
}

type Point = readonly [number, number, number];

/**
 * How much of an overlap the solver leaves between shapes that only touch, with room to spare: a shape the car cuts no
 * deeper is not overlapped, in metres.
 */
const TOUCH = 0.005;
/** Further than any overlap, from where a part is cast back to find how deep it lies, in metres. */
const CAST_FROM = 64;

type Desc = NonNullable<ReturnType<RapierApi['ColliderDesc']['convexHull']>>;
type PartShape = MotionCollider['shape'];

/** A part of the moving car as it lies. */
interface Part {
  readonly shape: PartShape;
  readonly position: ReturnType<MotionCollider['translation']>;
  readonly rotation: ReturnType<MotionCollider['rotation']>;
}

const partsOf = ({ car }: MovingCar): Part[] =>
  car.map((collider) => ({
    shape: collider.shape,
    position: collider.translation(),
    rotation: collider.rotation(),
  }));

/** Whether `part` overlaps the shape `desc` describes. */
const cuts = ({ shape, position, rotation }: Part, desc: Desc): boolean =>
  (shape.contactShape(position, rotation, desc.shape, desc.translation, desc.rotation, 0)?.distance ?? 0) < -TOUCH;

/** How far `part` must be carried along the level unit vector `way` to leave the shape `desc` describes. */
const depthAlong = ({ shape, position, rotation }: Part, desc: Desc, [x, , z]: Point): number => {
  const from = { x: position.x + x * CAST_FROM, y: position.y, z: position.z + z * CAST_FROM };
  const hit = shape.castShape(
    from,
    rotation,
    { x: -x, y: 0, z: -z },
    desc.shape,
    desc.translation,
    desc.rotation,
    { x: 0, y: 0, z: 0 },
    0,
    CAST_FROM,
    true,
  );
  return hit ? CAST_FROM - hit.time_of_impact : 0;
};

/** `v` turned by the quaternion. */
const turned = ({ x, y, z, w }: Desc['rotation'], [vx, vy, vz]: Point): Point => {
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};

/** A shape's corners in its collider's own frame. */
const cornersOf = (shape: ObstacleShape): readonly Point[] => {
  if (shape.kind === 'hull') {
    return shape.points;
  }
  const [x, y, z] = shape.half;
  return [-x, x].flatMap((a) => [-y, y].flatMap((b) => [-z, z].map((c): Point => [a, b, c])));
};

/** The four level ways along a shape's own sides, in a fixed order. */
const waysOf = (desc: Desc): Point[] =>
  (
    [
      [1, 0, 0],
      [0, 0, 1],
    ] as const
  ).flatMap((axis) => {
    const [x, , z] = turned(desc.rotation, axis);
    const length = Math.sqrt(x * x + z * z);
    // A side standing on end names no level way.
    return length < 0.5 ? [] : [[x / length, 0, z / length] as Point, [-x / length, 0, -z / length] as Point];
  });

/** A collider for `shape` at its true size, or none for a flat hull. */
const descOf = (api: Pick<RapierApi, 'ColliderDesc'>, shape: ObstacleShape): Desc | undefined => {
  if (shape.kind === 'box') {
    const [x, y, z] = shape.centre;
    const [hx, hy, hz] = shape.half;
    const { sin, cos } = sinCosOf(shape.yaw / 2);
    return api.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: 0, y: sin, z: 0, w: cos });
  }
  const { position, rotation } = shape.pose;
  const desc = api.ColliderDesc.convexHull(Float64Array.from(shape.points.flat()));
  return desc?.setTranslation(position.x, position.y, position.z).setRotation(rotation);
};

/** The mean of every corner of an obstacle, in the world. */
const middleOf = (shapes: readonly ObstacleShape[], descs: readonly Desc[]): Point => {
  const sum: [number, number, number] = [0, 0, 0];
  let count = 0;
  for (const [index, shape] of shapes.entries()) {
    const { translation, rotation } = descs[index]!;
    const at = [translation.x, translation.y, translation.z];
    for (const corner of cornersOf(shape)) {
      const offset = turned(rotation, corner);
      for (let axis = 0; axis < 3; axis++) {
        sum[axis]! += at[axis]! + offset[axis]!;
      }
      count += 1;
    }
  }
  return [sum[0] / count, sum[1] / count, sum[2] / count];
};

/**
 * `shape` drawn out by `span` behind the way back and to every side of it, up and down too, so that the car can leave it
 * that way only, while what it shows that way stays where it was.
 */
const drawnOut = (shape: ObstacleShape, desc: Desc, [wx, , wz]: Point, span: number): Float64Array => {
  const { x, y, z, w } = desc.rotation;
  const inverse = { x: -x, y: -y, z: -z, w };
  const offsets = [0, -span].flatMap((along) =>
    [-span, span].flatMap((across) =>
      [-span, span].map((up) => turned(inverse, [wx * along - wz * across, up, wz * along + wx * across])),
    ),
  );
  return Float64Array.from(
    cornersOf(shape).flatMap((corner) =>
      offsets.flatMap((offset) => corner.map((value, axis) => value + offset[axis]!)),
    ),
  );
};

export class ObstacleColliders {
  private readonly api: Pick<RapierApi, 'ColliderDesc'>;
  private readonly world: MotionWorld;
  private readonly source: ObstacleSource;
  private readonly moving: number;
  private readonly held = new Map<string, SavedObstacle>();
  /** What the last query found, whose shapes are the true sizes of what is held. */
  private found = new Map<string, VehicleObstacle>();
  /** The window last queried; none until the first update, which so checks every obstacle a restore brought. */
  private window: string | undefined;
  private examined = 0;
  private queries = 0;

  /** Starts empty, or takes back `saved` from a `world` restored from the snapshot taken with it. */
  constructor(
    {
      api,
      world,
      source,
      moving,
    }: { api: Pick<RapierApi, 'ColliderDesc'>; world: MotionWorld; source: ObstacleSource; moving: number },
    saved: readonly SavedObstacle[] = [],
  ) {
    this.api = api;
    this.world = world;
    this.source = source;
    this.moving = moving;
    for (const obstacle of saved) {
      this.held.set(obstacle.key, obstacle);
    }
  }

  /** Call before each step: brings the colliders to what stands in `window` now. */
  update(window: ObstacleReach, car: () => MovingCar): void {
    const added = this.query(window);
    const standing = [...this.held.values()].filter(({ standingIn }) => standingIn.length > 0);
    if (added.length === 0 && standing.length === 0) {
      return;
    }
    const moving = car();
    const parts = partsOf(moving);
    for (const { key } of standing) {
      this.giveBack(key, parts);
    }
    for (const obstacle of added) {
      this.add(obstacle, parts, moving);
    }
  }

  /** Drops what has gone or changed, and returns what is to be added, ordered by key. */
  private query(window: ObstacleReach): readonly VehicleObstacle[] {
    const signature = [window.pieces, window.builds].map(({ min, max }) => `${min.join()}:${max.join()}`).join();
    // Asked first, so it is asked every step.
    if (!this.source.changed(this.moving) && signature === this.window) {
      return [];
    }
    this.window = signature;
    const { obstacles, examined } = this.source.near(window, this.moving);
    this.examined = examined;
    this.queries += 1;
    this.found = new Map(obstacles.map((obstacle) => [obstacle.key, obstacle]));
    const gone = [...this.held.values()]
      .filter(({ key, signature: made }) => this.found.get(key)?.signature !== made)
      .map(({ key }) => key)
      .sort(compareCodeUnits);
    for (const key of gone) {
      for (const handle of this.held.get(key)!.colliders) {
        this.world.removeCollider(this.world.getCollider(handle), false);
      }
      this.held.delete(key);
    }
    // `obstacles` come ordered by key.
    return obstacles.filter(({ key }) => !this.held.has(key));
  }

  state(): SavedObstacle[] {
    return [...this.held.values()]
      .sort((a, b) => compareCodeUnits(a.key, b.key))
      .map(({ key, signature, colliders, standingIn }) => ({
        key,
        signature,
        colliders: [...colliders],
        standingIn: [...standingIn],
      }));
  }

  /** The handles of every obstacle collider. */
  handles(): number[] {
    return this.state().flatMap(({ colliders }) => colliders);
  }

  counts(): ObstacleCounts {
    return {
      obstacles: this.held.size,
      colliders: [...this.held.values()].reduce((sum, { colliders }) => sum + colliders.length, 0),
      examined: this.examined,
      queries: this.queries,
    };
  }

  private descsOf({ key, shapes }: VehicleObstacle): Desc[] {
    return shapes.map((shape) => {
      const desc = descOf(this.api, shape);
      if (!desc) {
        throw new Error(`Obstacle ${key} has a flat shape`);
      }
      return desc;
    });
  }

  /** Gives each stand-in the car has left its true size back, where that size would not overlap the car. */
  private giveBack(key: string, parts: readonly Part[]): void {
    const held = this.held.get(key)!;
    const obstacle = this.found.get(key)!;
    const standingIn = held.standingIn.filter((index) => {
      const desc = descOf(this.api, obstacle.shapes[index]!)!;
      if (parts.some((part) => cuts(part, desc))) {
        return true;
      }
      const collider = this.world.getCollider(held.colliders[index]!);
      collider.setShape(desc.shape);
      collider.setCollisionGroups(obstacle.build ? BUILD_GROUPS : FIXTURE_GROUPS);
      return false;
    });
    this.held.set(key, { ...held, standingIn });
  }

  /**
   * The solver pushes a shape out of a solid by the shortest way, which out of a thin or narrow one is often through it
   * or past its end. So a thing that appears through the car stands drawn out until the car has left it.
   */
  private add(obstacle: VehicleObstacle, parts: readonly Part[], car: MovingCar): void {
    const { key, signature, build, shapes } = obstacle;
    const descs = this.descsOf(obstacle);
    const colliders = descs.map((desc) =>
      this.world.createCollider(desc.setCollisionGroups(build ? BUILD_GROUPS : FIXTURE_GROUPS)),
    );
    const cut = descs.flatMap((desc, index) => (parts.some((part) => cuts(part, desc)) ? [index] : []));
    const standIns = cut.length > 0 ? this.standInsFor({ shapes, descs, cut }, parts, car) : undefined;
    for (const [at, shape] of standIns?.entries() ?? []) {
      const collider = colliders[cut[at]!]!;
      collider.setShape(shape.shape);
      // No wheel stands on what only stands in for a build.
      collider.setCollisionGroups(FIXTURE_GROUPS);
    }
    this.held.set(key, {
      key,
      signature,
      colliders: colliders.map(({ handle }) => handle),
      standingIn: standIns ? cut : [],
    });
  }

  /**
   * Stand-ins for the `cut` shapes, drawn out so that the way back to the car's side of the thing is the one the car
   * lies least deep in: a face met head on, rather than an end or a far side that happens to be near.
   */
  private standInsFor(
    { shapes, descs, cut }: { shapes: readonly ObstacleShape[]; descs: readonly Desc[]; cut: readonly number[] },
    parts: readonly Part[],
    { from, span }: MovingCar,
  ): Desc[] | undefined {
    const [mx, , mz] = middleOf(shapes, descs);
    let best: { standIns: Desc[]; depth: number } | undefined;
    for (const way of waysOf(descs[cut[0]!]!)) {
      if (way[0] * (from.x - mx) + way[2] * (from.z - mz) <= 0) {
        continue;
      }
      const standIns = cut.map((index) => {
        const { translation, rotation } = descs[index]!;
        return this.api.ColliderDesc.convexHull(drawnOut(shapes[index]!, descs[index]!, way, span))!
          .setTranslation(translation.x, translation.y, translation.z)
          .setRotation(rotation);
      });
      // Over every part, since a stand-in reaches parts the thing itself does not.
      const depth = Math.max(...standIns.flatMap((desc) => parts.map((part) => depthAlong(part, desc, way))));
      if (!best || depth < best.depth) {
        best = { standIns, depth };
      }
    }
    return best?.standIns;
  }
}
