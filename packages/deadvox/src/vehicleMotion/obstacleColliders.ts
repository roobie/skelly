/**
 * The solver's fixed colliders for what stands in a moving car's window: kept by the thing's key, so only what came,
 * went or changed is touched, in an order that is the keys' own.
 */

import { sinCosOf } from '@skelly/engine/math';
import { compareCodeUnits } from '@skelly/engine/packs';
import type { ObstacleShape, ObstacleSource, VehicleObstacle } from '@skelly/engine/vehicles';
import type { RapierApi } from '../core/rapier.ts';
import { BUILD_GROUPS, FIXTURE_GROUPS } from './collisionGroups.ts';
import type { MotionWorld } from './contactModel.ts';

type MotionCollider = ReturnType<MotionWorld['createCollider']>;

/** A box in world metres whose obstacles are wanted. */
export interface ObstacleWindow {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** One obstacle as a save keeps it beside the solver's snapshot, which holds its colliders. */
export interface SavedObstacle {
  readonly key: string;
  readonly signature: string;
  readonly colliders: readonly number[];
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

/**
 * The least a fixture's box is across when it appears through the moving car, in metres. The solver pushes a shape out
 * of a solid by the shortest way, which through a thin sheet or post is out the far side, so the box is deepened away
 * from the car.
 */
const DEEP = 1;

/** Deepens `collider`, a box, on the side away from `from` if it cuts any of `car`. */
const deepenAwayFrom = (
  collider: MotionCollider,
  { centre, half, yaw }: Extract<ObstacleShape, { kind: 'box' }>,
  { car, from }: MovingCar,
): void => {
  if (!car.some((part) => (part.contactCollider(collider, 0)?.distance ?? 0) < 0)) {
    return;
  }
  const { sin, cos } = sinCosOf(yaw);
  const [dx, dz] = [from.x - centre[0], from.z - centre[2]];
  const offset = [dx * cos - dz * sin, dx * sin + dz * cos] as const;
  const deep = [Math.max(half[0], DEEP / 2), Math.max(half[2], DEEP / 2)] as const;
  const x = offset[0] < 0 ? deep[0] - half[0] : half[0] - deep[0];
  const z = offset[1] < 0 ? deep[1] - half[2] : half[2] - deep[1];
  collider.setHalfExtents({ x: deep[0], y: half[1], z: deep[1] });
  collider.setTranslation({ x: centre[0] + x * cos + z * sin, y: centre[1], z: centre[2] - x * sin + z * cos });
};

/** The moving car's colliders, and where it is. */
export interface MovingCar {
  readonly car: readonly MotionCollider[];
  readonly from: { readonly x: number; readonly z: number };
}

const descOf = (api: Pick<RapierApi, 'ColliderDesc'>, shape: ObstacleShape) => {
  if (shape.kind === 'box') {
    const [x, y, z] = shape.centre;
    const [hx, hy, hz] = shape.half;
    const { sin, cos } = sinCosOf(shape.yaw / 2);
    return api.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: 0, y: sin, z: 0, w: cos });
  }
  const { position, rotation } = shape.pose;
  return api.ColliderDesc.convexHull(Float64Array.from(shape.points.flat()))
    ?.setTranslation(position.x, position.y, position.z)
    .setRotation(rotation);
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
  update(window: ObstacleWindow, car: () => MovingCar): void {
    const signature = `${window.min.join()}:${window.max.join()}`;
    // Asked first, so it is asked every step.
    if (!this.source.changed(this.moving) && signature === this.window) {
      return;
    }
    this.window = signature;
    const { obstacles, examined } = this.source.near(window.min, window.max, this.moving);
    this.examined = examined;
    this.queries += 1;
    const wanted = new Map(obstacles.map((obstacle) => [obstacle.key, obstacle]));
    const gone = [...this.held.values()]
      .filter(({ key, signature: made }) => wanted.get(key)?.signature !== made)
      .map(({ key }) => key)
      .sort(compareCodeUnits);
    for (const key of gone) {
      for (const handle of this.held.get(key)!.colliders) {
        this.world.removeCollider(this.world.getCollider(handle), false);
      }
      this.held.delete(key);
    }
    // `obstacles` come ordered by key.
    const added = obstacles.filter(({ key }) => !this.held.has(key));
    if (added.length > 0) {
      const moving = car();
      for (const obstacle of added) {
        this.add(obstacle, moving);
      }
    }
  }

  state(): SavedObstacle[] {
    return [...this.held.values()]
      .sort((a, b) => compareCodeUnits(a.key, b.key))
      .map(({ key, signature, colliders }) => ({ key, signature, colliders: [...colliders] }));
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

  private add({ key, signature, build, shapes }: VehicleObstacle, car: MovingCar): void {
    const colliders = shapes.map((shape) => {
      const desc = descOf(this.api, shape);
      if (!desc) {
        throw new Error(`Obstacle ${key} has a flat shape`);
      }
      const collider = this.world.createCollider(desc.setCollisionGroups(build ? BUILD_GROUPS : FIXTURE_GROUPS));
      if (!build && shape.kind === 'box') {
        deepenAwayFrom(collider, shape, car);
      }
      return collider.handle;
    });
    this.held.set(key, { key, signature, colliders });
  }
}
