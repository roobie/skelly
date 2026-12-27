/**
 * The solver's fixed colliders for what stands in a moving car's window: kept by the thing's key, so only what came,
 * went or changed is touched, in an order that is the keys' own.
 */

import { sinCosOf } from '@skelly/engine/math';
import { compareCodeUnits } from '@skelly/engine/packs';
import type { ObstacleReach, ObstacleShape, ObstacleSource, VehicleObstacle } from '@skelly/engine/vehicles';
import type { RapierApi } from '../core/rapier.ts';
import {
  BUILD_GROUPS,
  FIXTURE_GROUPS,
  meetingAnything,
  meetingNothing,
  meetsNothing,
  WALL_GROUPS,
} from './collisionGroups.ts';
import type { MotionWorld } from './contactModel.ts';

type MotionCollider = ReturnType<MotionWorld['createCollider']>;

/** One obstacle as a save keeps it beside the solver's snapshot, which holds its colliders. */
export interface SavedObstacle {
  readonly key: string;
  readonly signature: string;
  readonly colliders: readonly number[];
  /** The wall standing for those of its `colliders` that meet nothing, while the car cuts any of them. */
  readonly wall: number | null;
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

/** The moving car's colliders, each a hull, and how it lies. */
export interface MovingCar {
  readonly car: readonly MotionCollider[];
  /** Its centre of mass. */
  readonly from: { readonly x: number; readonly z: number };
  readonly rotation: Quaternion;
  /** No two points of the car are further apart than this, in metres. */
  readonly span: number;
}

type Point = readonly [number, number, number];
type Quaternion = Desc['rotation'];

/**
 * How much of an overlap the solver leaves between shapes that only touch, with room to spare: a shape the car cuts no
 * deeper is not overlapped, in metres.
 */
const TOUCH = 0.005;

type Desc = NonNullable<ReturnType<RapierApi['ColliderDesc']['convexHull']>>;

/** Whether any part of the car overlaps `collider`, whatever their groups. */
const cuts = (car: readonly MotionCollider[], collider: MotionCollider): boolean =>
  car.some((part) => (part.contactCollider(collider, 0)?.distance ?? 0) < -TOUCH);

/** A hull of the car as it is, and the shape it would take where it lies. */
export interface ReshapedHull {
  readonly collider: MotionCollider;
  readonly shape: Desc['shape'];
}

/** Where a shape lies in the world. */
export interface ShapePose {
  readonly translation: { readonly x: number; readonly y: number; readonly z: number };
  readonly rotation: Quaternion;
}

/** How far the solver's distance between two shapes that only touch can read from none, in metres. */
const NUMERICAL_CONTACT = 1e-6;

/**
 * Whether `hull` would come to overlap the shape at `at` by more than `allowed` metres, and more than it does now.
 * Unlike an overlap the car already has, one a new shape begins with is the solver's to push out on the next step, so a
 * new shape is allowed none.
 */
export const deepens = (
  { collider, shape }: ReshapedHull,
  other: Desc['shape'],
  { translation, rotation }: ShapePose,
  allowed: number = NUMERICAL_CONTACT,
): boolean => {
  const then =
    shape.contactShape(collider.translation(), collider.rotation(), other, translation, rotation, 0)?.distance ?? 0;
  const now = collider.contactShape(other, translation, rotation, 0)?.distance ?? 0;
  return then < -allowed && then < Math.min(now, 0) - NUMERICAL_CONTACT;
};

/** `v` turned by the quaternion. */
const turned = ({ x, y, z, w }: Quaternion, [vx, vy, vz]: Point): Point => {
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};

export const placed = (
  { x, y, z }: { readonly x: number; readonly y: number; readonly z: number },
  rotation: Quaternion,
  corner: Point,
): Point => {
  const [ox, oy, oz] = turned(rotation, corner);
  return [x + ox, y + oy, z + oz];
};

/** A shape's corners in its collider's own frame. */
const cornersOf = (shape: ObstacleShape): readonly Point[] => {
  if (shape.kind === 'hull') {
    return shape.points;
  }
  const [x, y, z] = shape.half;
  return [-x, x].flatMap((a) => [-y, y].flatMap((b) => [-z, z].map((c): Point => [a, b, c])));
};

const carCorners = ({ car }: MovingCar): Point[] =>
  car.flatMap((collider) => {
    // The solver's own, which a restored world holds too: a collider's `shape` keeps the points it was made from.
    const vertices = collider.vertices();
    const position = collider.translation();
    const rotation = collider.rotation();
    return Array.from({ length: vertices.length / 3 }, (_, at) =>
      placed(position, rotation, [vertices[at * 3]!, vertices[at * 3 + 1]!, vertices[at * 3 + 2]!]),
    );
  });

const along = ([x, , z]: Point, [wx, , wz]: Point): number => x * wx + z * wz;

/** The level ways along each of a turned frame's own axes, both ways along each, in a fixed order. */
const waysOf = (rotation: Quaternion): Point[] =>
  (
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ] as const
  ).flatMap((axis) => {
    const [x, , z] = turned(rotation, axis);
    const length = Math.sqrt(x * x + z * z);
    // An axis standing on end names no level way.
    return length < 0.5 ? [] : [[x / length, 0, z / length] as Point, [-x / length, 0, -z / length] as Point];
  });

/** A collider for `shape`, or none for a flat hull. */
export const descOf = (api: Pick<RapierApi, 'ColliderDesc'>, shape: ObstacleShape): Desc | undefined => {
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

/** The corners of each of `shapes` in the world, placed as `descs` place them. */
const worldCorners = (shapes: readonly ObstacleShape[], descs: readonly Desc[]): Point[][] =>
  shapes.map((shape, index) => {
    const { translation, rotation } = descs[index]!;
    return cornersOf(shape).map((corner) => placed(translation, rotation, corner));
  });

type Range = readonly [number, number];

/** The least and the most of `values`. */
const rangeOf = (values: readonly number[]): Range => [Math.min(...values), Math.max(...values)];

/** Halfway between the least and the most of `values`. */
const midOf = (values: readonly number[]): number => {
  const [least, most] = rangeOf(values);
  return (least + most) / 2;
};

const meet = ([a, b]: Range, [c, d]: Range): boolean => a < d && c < b;

/**
 * Which of `shapes` stand in the car's way out along `way`, level with it and in line with it, how far along `way` the
 * face of a wall for them lies, and how deep behind it the car lies.
 */
const faceAlong = (
  shapes: readonly (readonly Point[])[],
  car: readonly Point[],
  way: Point,
): { readonly inWay: readonly number[]; readonly face: number; readonly depth: number } => {
  const [wx, , wz] = way;
  const across: Point = [-wz, 0, wx];
  const carAcross = rangeOf(car.map((corner) => along(corner, across)));
  const carUp = rangeOf(car.map(([, y]) => y));
  let face = Number.NEGATIVE_INFINITY;
  const inWay: number[] = [];
  for (const [index, corners] of shapes.entries()) {
    if (
      meet(rangeOf(corners.map((corner) => along(corner, across))), carAcross) &&
      meet(rangeOf(corners.map(([, y]) => y)), carUp)
    ) {
      face = Math.max(face, ...corners.map((corner) => along(corner, way)));
      inWay.push(index);
    }
  }
  return { inWay, face, depth: face - Math.min(...car.map((corner) => along(corner, way))) };
};

export class ObstacleColliders {
  private readonly api: Pick<RapierApi, 'ColliderDesc'>;
  private readonly world: MotionWorld;
  private readonly source: ObstacleSource;
  private readonly moving: number;
  private readonly held = new Map<string, SavedObstacle>();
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
    const walled = this.inOrder().filter(({ wall }) => wall !== null);
    if (added.length === 0 && walled.length === 0) {
      return;
    }
    const moving = car();
    for (const obstacle of walled) {
      this.takeDown(obstacle, moving);
    }
    for (const obstacle of added) {
      this.add(obstacle, moving);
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
    const found = new Map(obstacles.map((obstacle) => [obstacle.key, obstacle.signature]));
    for (const { key, signature: made, colliders, wall } of this.inOrder()) {
      if (found.get(key) === made) {
        continue;
      }
      for (const handle of wall === null ? colliders : [...colliders, wall]) {
        this.world.removeCollider(this.world.getCollider(handle), false);
      }
      this.held.delete(key);
    }
    // `obstacles` come ordered by key.
    return obstacles.filter(({ key }) => !this.held.has(key));
  }

  private inOrder(): SavedObstacle[] {
    return [...this.held.values()].sort((a, b) => compareCodeUnits(a.key, b.key));
  }

  state(): SavedObstacle[] {
    return this.inOrder().map(({ key, signature, colliders, wall }) => ({
      key,
      signature,
      colliders: [...colliders],
      wall,
    }));
  }

  /** The handles of every obstacle collider, the walls aside. */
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

  /**
   * Whether the car, its hulls `car` taking the shapes in `changed`, would go further into a wall that stays. A wall
   * the car would then need no more is no bar, since it comes down before the next step.
   */
  walls(car: readonly MotionCollider[], changed: readonly ReshapedHull[]): boolean {
    return this.inOrder().some(({ colliders, wall }) => {
      if (wall === null) {
        return false;
      }
      const stays = colliders
        .map((handle) => this.world.getCollider(handle))
        .filter((collider) => meetsNothing(collider.collisionGroups()))
        .some((hidden) =>
          car.some((part) => {
            const next = changed.find(({ collider }) => collider.handle === part.handle);
            const contact = next
              ? next.shape.contactShape(
                  part.translation(),
                  part.rotation(),
                  hidden.shape,
                  hidden.translation(),
                  hidden.rotation(),
                  0,
                )
              : part.contactCollider(hidden, 0);
            return (contact?.distance ?? 0) < -TOUCH;
          }),
        );
      const solid = this.world.getCollider(wall);
      return (
        stays &&
        changed.some((hull) =>
          deepens(hull, solid.shape, { translation: solid.translation(), rotation: solid.rotation() }, TOUCH),
        )
      );
    });
  }

  /** Takes a wall down once the car cuts nothing it stands for, and lets those colliders meet things again. */
  private takeDown(obstacle: SavedObstacle, { car }: MovingCar): void {
    const hidden = obstacle.colliders
      .map((handle) => this.world.getCollider(handle))
      .filter((collider) => meetsNothing(collider.collisionGroups()));
    if (hidden.some((collider) => cuts(car, collider))) {
      return;
    }
    for (const collider of hidden) {
      collider.setCollisionGroups(meetingAnything(collider.collisionGroups()));
    }
    this.world.removeCollider(this.world.getCollider(obstacle.wall!), false);
    this.held.set(obstacle.key, { ...obstacle, wall: null });
  }

  /**
   * The solver pushes a shape out of a solid by the shortest way, which out of a thin or narrow one is often through it
   * or past its end. So while the car cuts a thing that appeared through it, a wall stands for what of the thing is in
   * the car's way out: a part there that the car had not yet cut would push it its own way as it left.
   */
  private add(obstacle: VehicleObstacle, car: MovingCar): void {
    const { key, signature, build, shapes } = obstacle;
    const descs = this.descsOf(obstacle);
    const colliders = descs.map((desc) =>
      this.world.createCollider(desc.setCollisionGroups(build ? BUILD_GROUPS : FIXTURE_GROUPS)),
    );
    const first = colliders.findIndex((collider) => cuts(car.car, collider));
    const stood = first < 0 ? undefined : this.wallFor(worldCorners(shapes, descs), descs[first]!.rotation, car);
    for (const index of stood?.inWay ?? []) {
      const collider = colliders[index]!;
      collider.setCollisionGroups(meetingNothing(collider.collisionGroups()));
    }
    this.held.set(key, {
      key,
      signature,
      colliders: colliders.map(({ handle }) => handle),
      wall: stood?.wall ?? null,
    });
  }

  /**
   * A wall for the thing whose shapes have these corners: of the level ways along the car's own axes and those of the
   * shape it cuts, turned as `cut`, it faces the one on the car's side of the thing that the car lies least deep behind,
   * or of them all when none is on its side. It reaches past the whole thing, so nothing gets round it. Returns it with
   * the shapes it stands for, which are those in the car's way out along the way it faces.
   */
  private wallFor(
    shapes: readonly (readonly Point[])[],
    cut: Quaternion,
    car: MovingCar,
  ): { readonly wall: number; readonly inWay: readonly number[] } {
    const theirs = shapes.flat();
    const mx = midOf(theirs.map(([x]) => x));
    const mz = midOf(theirs.map(([, , z]) => z));
    const own = carCorners(car);
    const candidates = [...waysOf(cut), ...waysOf(car.rotation)].map((out) => ({
      way: out,
      ...faceAlong(shapes, own, out),
      near: out[0] * (car.from.x - mx) + out[2] * (car.from.z - mz) > 0,
    }));
    const onItsSide = candidates.filter(({ near }) => near);
    const { way, face, inWay } = (onItsSide.length > 0 ? onItsSide : candidates).reduce((best, each) =>
      each.depth < best.depth ? each : best,
    );
    const [wx, , wz] = way;
    const across: Point = [-wz, 0, wx];
    const [left, right] = rangeOf(theirs.map((corner) => along(corner, across)));
    const [low, high] = rangeOf(theirs.map(([, y]) => y));
    const { span } = car;
    const middle = face - span / 2;
    const side = (left + right) / 2;
    // A turn about the up axis that takes x to the way out, by half angles.
    const turn = { x: 0, y: (wz > 0 ? -1 : 1) * Math.sqrt((1 - wx) / 2), z: 0, w: Math.sqrt((1 + wx) / 2) };
    const { handle } = this.world.createCollider(
      this.api.ColliderDesc.cuboid(span / 2, (high - low) / 2 + span, (right - left) / 2 + span)
        .setTranslation(wx * middle + across[0] * side, (low + high) / 2, wz * middle + across[2] * side)
        .setRotation(turn)
        .setCollisionGroups(WALL_GROUPS),
    );
    return { wall: handle, inWay };
  }
}
