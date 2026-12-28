/**
 * What a moving build meets besides the ground (`packages/deadvox/docs/vehicles.md`, "The game's vehicle physics"):
 * standing furniture, doors and windows, and the builds at rest, each as solid shapes in world metres. Derived from the
 * world and never saved; what a save keeps of it is the port's own.
 */
import { type BlockEntities, type BlockEntity, type BlockingBox, panelFor, poseKey } from './blockEntities.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { Registry } from './content.ts';
import { boxSource, type ConvexPiece, convexPiece, transformSource } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { sinCosOf } from './exactTrig.ts';
import { carModelOf, parkedPlacementOf } from './vehicleCarModel.ts';
import { envelopesOf } from './vehicleEnvelopes.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import { VehicleParts } from './vehicleParts.ts';
import { type BodyPose, bodyPoseOf, IDENTITY_POSE } from './vehiclePose.ts';
import type { VehiclePartProjection } from './vehicleProjection.ts';
import { windowParts } from './windowParts.ts';

/** One solid in world metres: a box turned about the world's up axis, or a convex hull of points in a posed frame. */
export type ObstacleShape =
  | { readonly kind: 'box'; readonly centre: Readonly<Vec3>; readonly half: Readonly<Vec3>; readonly yaw: number }
  | { readonly kind: 'hull'; readonly points: readonly Readonly<Vec3>[]; readonly pose: BodyPose };

/** One piece of furniture or one build at rest. */
export interface VehicleObstacle {
  /** Names the thing for as long as it lasts, in a save too. */
  readonly key: string;
  /** Of the thing's shapes, so a reader that holds them knows when to make them again. */
  readonly signature: string;
  /** Whether it is a build at rest, which wheels may stand on, rather than a fixture. */
  readonly build: boolean;
  readonly shapes: readonly ObstacleShape[];
}

export interface ObstacleQuery {
  /** The obstacles whose bounds meet the box asked after, ordered by key. */
  readonly obstacles: readonly VehicleObstacle[];
  /** How many pieces and builds were looked at to find them. */
  readonly examined: number;
}

/** A box in world metres. */
export interface WorldBox {
  readonly min: Readonly<Vec3>;
  readonly max: Readonly<Vec3>;
}

/** Where obstacles are wanted, for each kind on its own since the two cost a solver very differently. */
export interface ObstacleReach {
  readonly pieces: WorldBox;
  readonly builds: WorldBox;
}

export interface ObstacleSource {
  /**
   * Whether any obstacle may have come, gone or changed since this was last asked, build `except`, the moving one,
   * aside. Ask it every step, so no change is past the reach of the collections' journals.
   */
  readonly changed: (except: number) => boolean;
  /** The obstacles whose bounds meet the box of their kind, build `except` aside. */
  readonly near: (reach: ObstacleReach, except: number) => ObstacleQuery;
}

/** Nothing stands in the way. */
export const NO_OBSTACLES: ObstacleSource = {
  changed: () => false,
  near: () => ({ obstacles: [], examined: 0 }),
};

interface Bounds {
  readonly min: Vec3;
  readonly max: Vec3;
}

interface Made {
  readonly obstacle: VehicleObstacle;
  readonly bounds: Bounds | undefined;
}

/** FNV-1a over the text of the numbers, which is the same before and after a save, `-0` and all. */
const hashOf = (text: string): string => {
  let [a, b] = [0x81_1c_9d_c5, 0x01_00_01_93];
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 0x01_00_01_93);
    b = Math.imul(b ^ code, 0x85_eb_ca_6b);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
};

const numbersOf = (shape: ObstacleShape): readonly number[] =>
  shape.kind === 'box'
    ? [...shape.centre, ...shape.half, shape.yaw]
    : [
        ...shape.points.flat(),
        shape.pose.position.x,
        shape.pose.position.y,
        shape.pose.position.z,
        shape.pose.rotation.x,
        shape.pose.rotation.y,
        shape.pose.rotation.z,
        shape.pose.rotation.w,
      ];

const signatureOf = (shapes: readonly ObstacleShape[]): string =>
  hashOf(shapes.map((shape) => `${shape.kind}:${numbersOf(shape).join()}`).join('|'));

const obstacleOf = (key: string, build: boolean, shapes: readonly ObstacleShape[]): VehicleObstacle => ({
  key,
  build,
  shapes,
  signature: signatureOf(shapes),
});

/** A shape's bounds in world metres. */
const boundsOfShape = (shape: ObstacleShape): Bounds => {
  if (shape.kind === 'box') {
    const { sin, cos } = sinCosOf(shape.yaw);
    const [hx, hy, hz] = shape.half;
    const half: Vec3 = [Math.abs(cos) * hx + Math.abs(sin) * hz, hy, Math.abs(sin) * hx + Math.abs(cos) * hz];
    return {
      min: shape.centre.map((value, axis) => value - half[axis]!) as Vec3,
      max: shape.centre.map((value, axis) => value + half[axis]!) as Vec3,
    };
  }
  const { position, rotation } = shape.pose;
  const { x, y, z, w } = rotation;
  const min: Vec3 = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max: Vec3 = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const [px, py, pz] of shape.points) {
    // The point turned by the quaternion, then carried.
    const tx = 2 * (y * pz - z * py);
    const ty = 2 * (z * px - x * pz);
    const tz = 2 * (x * py - y * px);
    const at = [
      position.x + px + w * tx + (y * tz - z * ty),
      position.y + py + w * ty + (z * tx - x * tz),
      position.z + pz + w * tz + (x * ty - y * tx),
    ];
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, at[axis]!);
      max[axis] = Math.max(max[axis]!, at[axis]!);
    }
  }
  return { min, max };
};

const boundsOfShapes = (shapes: readonly ObstacleShape[]): Bounds | undefined => {
  if (shapes.length === 0) {
    return undefined;
  }
  const each = shapes.map(boundsOfShape);
  return {
    min: [0, 1, 2].map((axis) => Math.min(...each.map(({ min }) => min[axis]!))) as Vec3,
    max: [0, 1, 2].map((axis) => Math.max(...each.map(({ max }) => max[axis]!))) as Vec3,
  };
};

const meets = (bounds: Bounds, low: Readonly<Vec3>, high: Readonly<Vec3>): boolean =>
  [0, 1, 2].every((axis) => bounds.min[axis]! < high[axis]! && bounds.max[axis]! > low[axis]!);

/**
 * Boxes of cells joined where they share a whole face, along x, then z, then y, so a piece of many cells is a few
 * solids with no seam a car could catch on within them.
 */
export const mergeBoxes = (boxes: readonly BlockingBox[]): BlockingBox[] => {
  let merged: { pos: Vec3; size: Vec3 }[] = boxes.map(({ pos, size }) => ({ pos: [...pos], size: [...size] }));
  for (const along of [0, 2, 1]) {
    const [first, second] = [0, 1, 2].filter((axis) => axis !== along) as [number, number];
    const across = ({ pos, size }: { pos: Vec3; size: Vec3 }) =>
      [pos[first], size[first], pos[second], size[second]] as number[];
    merged.sort((a, b) => {
      const [left, right] = [across(a), across(b)];
      const differs = left.findIndex((value, at) => value !== right[at]);
      return differs < 0 ? a.pos[along]! - b.pos[along]! : left[differs]! - right[differs]!;
    });
    const joined: typeof merged = [];
    for (const box of merged) {
      const last = joined.at(-1);
      if (
        last &&
        last.pos[along]! + last.size[along]! === box.pos[along] &&
        across(last).every((value, at) => value === across(box)[at])
      ) {
        last.size[along] = last.size[along]! + box.size[along]!;
      } else {
        joined.push(box);
      }
    }
    merged = joined;
  }
  return merged;
};

/** A panel about its hinge, as doors and sashes are drawn, as a box in the world. */
const panelShape = ({
  pivot,
  center,
  size,
  rotationY,
}: {
  pivot: Readonly<Vec3>;
  center: Readonly<Vec3>;
  size: Readonly<Vec3>;
  rotationY: number;
}): ObstacleShape => {
  const { sin, cos } = sinCosOf(rotationY);
  return {
    kind: 'box',
    centre: [
      pivot[0] + cos * center[0] + sin * center[2],
      pivot[1] + center[1],
      pivot[2] - sin * center[0] + cos * center[2],
    ],
    half: [size[0] / 2, size[1] / 2, size[2] / 2],
    yaw: rotationY,
  };
};

/** The swung sash of an open window as one panel, its rails and pane together. */
const sashShape = (entities: BlockEntities, entity: BlockEntity, blockSize: number): ObstacleShape | undefined => {
  const parts = windowParts(entity, entities.defOf(entity), blockSize, entities.boardingOf(entity)).filter(
    ({ kind }) => kind === 'sash' || kind === 'pane',
  );
  const first = parts[0]?.box;
  if (!first) {
    return;
  }
  const min = [0, 1, 2].map((axis) =>
    Math.min(...parts.map(({ box }) => box.center[axis]! - box.size[axis]! / 2)),
  ) as Vec3;
  const max = [0, 1, 2].map((axis) =>
    Math.max(...parts.map(({ box }) => box.center[axis]! + box.size[axis]! / 2)),
  ) as Vec3;
  return panelShape({
    pivot: first.pivot,
    center: min.map((value, axis) => (value + max[axis]!) / 2) as Vec3,
    size: max.map((value, axis) => value - min[axis]!) as Vec3,
    rotationY: first.rotationY,
  });
};

/** The door leaf or window sash a piece holds swung out of its cells, if it has one. */
const swungShape = (entities: BlockEntities, entity: BlockEntity, blockSize: number): ObstacleShape | undefined => {
  const def = entities.defOf(entity);
  if (def.window) {
    const open = entity.window?.open && !entities.boardedUp(entity);
    return open ? sashShape(entities, entity, blockSize) : undefined;
  }
  return def.door && entity.open && !entity.broken ? panelShape(panelFor(entity, def, blockSize)) : undefined;
};

/**
 * A piece's solids: the cells that stop a body, and the leaf or sash swung out of them. A shut door is so as thick as
 * its cell, as it is to a body on foot, rather than the thin panel it is drawn as.
 */
const pieceShapes = (entities: BlockEntities, entity: BlockEntity, blockSize: number): ObstacleShape[] => {
  const shapes: ObstacleShape[] = mergeBoxes(entities.blockingBoxes(entity)).map(({ pos, size }) => ({
    kind: 'box',
    centre: pos.map((value, axis) => (value + size[axis]! / 2) * blockSize) as Vec3,
    half: size.map((value) => (value * blockSize) / 2) as Vec3,
    yaw: 0,
  }));
  const swung = swungShape(entities, entity, blockSize);
  if (swung) {
    shapes.push(swung);
  }
  return shapes;
};

/** A box turned about the up axis as a convex piece. */
const turnedPiece = ({ centre, half, yaw }: Extract<ObstacleShape, { kind: 'box' }>): ConvexPiece => {
  const { sin, cos } = sinCosOf(yaw);
  const local = boxSource({ min: half.map((value) => -value) as Vec3, max: [...half] });
  return convexPiece(
    transformSource(local, ([x, y, z]) => [
      centre[0] + cos * x + sin * z,
      centre[1] + y,
      centre[2] - sin * x + cos * z,
    ]),
  );
};

export interface VehicleObstaclesOptions {
  readonly registry: Registry;
  readonly entities: BlockEntities;
  readonly vehicles: VehicleInstances;
  readonly blockSize: number;
}

/** The obstacles of one world, found near a car through the collections' column indexes rather than by scanning them. */
export class VehicleObstacles implements ObstacleSource {
  private readonly options: VehicleObstaclesOptions;
  private readonly pieces = new WeakMap<BlockEntity, Made & { readonly pose: string }>();
  /** A build's shapes, kept while its projection stands: a rebuild, restow or move makes a new one. */
  private readonly builds = new WeakMap<readonly VehiclePartProjection[], Made>();
  private seenPieces: number | undefined;
  private seenBuilds: number | undefined;
  /** The furthest, in blocks, that a swung leaf or sash reaches past its piece's cells. */
  private readonly swing: number;

  constructor(options: VehicleObstaclesOptions) {
    this.options = options;
    this.swing = Math.max(
      0,
      ...[...options.registry.furniture.values()].flatMap((def) => (def.door || def.window ? def.size : [])),
    );
  }

  changed(except: number): boolean {
    const { entities, vehicles } = this.options;
    const [pieces, builds] = [entities.standing, vehicles.revision];
    let changed = pieces !== this.seenPieces;
    if (builds !== this.seenBuilds) {
      const ids = this.seenBuilds === undefined ? undefined : vehicles.changesSince(this.seenBuilds);
      changed ||= ids === undefined || ids.some((id) => id !== except);
    }
    this.seenPieces = pieces;
    this.seenBuilds = builds;
    return changed;
  }

  near(reach: ObstacleReach, except: number): ObstacleQuery {
    const { registry, entities, vehicles, blockSize } = this.options;
    const obstacles: VehicleObstacle[] = [];
    const keep = ({ obstacle, bounds }: Made, box: WorldBox): void => {
      if (bounds && meets(bounds, box.min, box.max)) {
        obstacles.push(obstacle);
      }
    };
    const pieces = entities.near(
      reach.pieces.min.map((value) => value / blockSize - this.swing) as Vec3,
      reach.pieces.max.map((value) => value / blockSize + this.swing) as Vec3,
    );
    for (const entity of pieces) {
      keep(this.pieceOf(entity), reach.pieces);
    }
    const parts = VehicleParts.of(registry, vehicles, blockSize);
    const builds = parts.near(reach.builds.min, reach.builds.max);
    for (const id of builds) {
      // One that something else is moving blocks nothing until it stops.
      if (id !== except && !vehicles.carried(id)?.moving) {
        keep(this.buildOf(id, parts.partsOf(id)), reach.builds);
      }
    }
    obstacles.sort((a, b) => compareCodeUnits(a.key, b.key));
    return { obstacles, examined: pieces.length + builds.length };
  }

  /**
   * The door leaves and window sashes swung out of their cells that may reach into a box of world metres, as solids.
   * They stand outside the cells a body or a swing meets otherwise.
   */
  swungNear({ min, max }: WorldBox): ConvexPiece[] {
    const { entities, blockSize } = this.options;
    return entities
      .near(
        min.map((value) => value / blockSize - this.swing) as Vec3,
        max.map((value) => value / blockSize + this.swing) as Vec3,
      )
      .flatMap((entity) => {
        const swung = swungShape(entities, entity, blockSize);
        return swung?.kind === 'box' ? [turnedPiece(swung)] : [];
      });
  }

  private pieceOf(entity: BlockEntity): Made {
    const pose = poseKey(entity);
    let made = this.pieces.get(entity);
    if (made?.pose !== pose) {
      const shapes = pieceShapes(this.options.entities, entity, this.options.blockSize);
      made = { pose, obstacle: obstacleOf(`piece:${entity.uid}`, false, shapes), bounds: boundsOfShapes(shapes) };
      this.pieces.set(entity, made);
    }
    return made;
  }

  /** A build at rest as the moving car is made, one envelope a part, at the pose it rests at. */
  private buildOf(id: number, projection: readonly VehiclePartProjection[]): Made {
    let made = this.builds.get(projection);
    if (!made) {
      const { registry, vehicles, blockSize } = this.options;
      const vehicle = vehicles.get(id)!;
      const pose = bodyPoseOf(parkedPlacementOf(vehicle, blockSize), vehicles.carried(id)?.pose ?? IDENTITY_POSE);
      const shapes: ObstacleShape[] = envelopesOf(registry, vehicle, carModelOf(registry, vehicle)).map(
        ({ points }) => ({ kind: 'hull', points, pose }),
      );
      made = { obstacle: obstacleOf(`build:${id}`, true, shapes), bounds: boundsOfShapes(shapes) };
      this.builds.set(projection, made);
    }
    return made;
  }
}
