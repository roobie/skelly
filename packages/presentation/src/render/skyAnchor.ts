import type { SkyBounds } from '@skelly/engine/sky';
import { BufferAttribute, type BufferGeometry, type Material, Matrix3, type Matrix4, Vector3 } from 'three';

/** Vertex attribute holding where a surface samples the sky from; the sky receiver patch reads it when `SKY_ANCHOR` is defined. */
export const SKY_ANCHOR_ATTRIBUTE = 'skyAnchor';

/** How far, in blocks, the receiver steps out along a surface's normal from its anchor before it samples the sky. */
export const SKY_RECEIVER_STEP = 0.5;

/**
 * Gives a shaped piece's geometry a sky anchor per vertex: the vertex pushed along its normal to the face of the
 * piece's envelope (`size` in blocks, x and z centred, y from 0). The sky field counts every cell of the envelope
 * as blocked, so a surface set back from the envelope reads its own blocked cell and renders black; sampling from
 * the envelope face reads the open cell outside it, as a box that fills its cells does.
 */
export const addSkyAnchors = (geometry: BufferGeometry, size: readonly [number, number, number]): void => {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const lower = [-size[0] / 2, 0, -size[2] / 2];
  const upper = [size[0] / 2, size[1], size[2] / 2];
  const anchors = new Float32Array(position.count * 3);
  for (let vertex = 0; vertex < position.count; vertex++) {
    const point = [position.getX(vertex), position.getY(vertex), position.getZ(vertex)];
    const direction = [normal.getX(vertex), normal.getY(vertex), normal.getZ(vertex)];
    let reach = Number.POSITIVE_INFINITY;
    for (let axis = 0; axis < 3; axis++) {
      const along = direction[axis]!;
      if (Math.abs(along) > 1e-6) {
        reach = Math.min(reach, ((along > 0 ? upper[axis]! : lower[axis]!) - point[axis]!) / along);
      }
    }
    const distance = Number.isFinite(reach) ? Math.max(reach, 0) : 0;
    for (let axis = 0; axis < 3; axis++) {
      anchors[vertex * 3 + axis] = point[axis]! + direction[axis]! * distance;
    }
  }
  geometry.setAttribute(SKY_ANCHOR_ATTRIBUTE, new BufferAttribute(anchors, 3));
};

/** How far, in blocks, a surface looks along its normal for an open cell, and how finely. */
const CELL_EXIT_REACH = 2;
const CELL_EXIT_STEP = 0.25;

/** A ray leaving a surface it lies on would otherwise count that surface's own box as ahead of it. */
const ENTRY_EPSILON = 1e-4;

/**
 * How far, in blocks, own geometry can cut a surface's search short: the search ends half a step past its reach, and
 * the sample stays a receiver step short of the geometry. Geometry farther along a ray changes no anchor, so a ray
 * stops looking past it; the further half step covers rounding.
 */
export const OWN_GEOMETRY_REACH = CELL_EXIT_REACH + CELL_EXIT_STEP + SKY_RECEIVER_STEP;

/** Boxes this many or fewer share a leaf of `OwnGeometry`'s tree. */
const LEAF_BOXES = 4;

/** Where a ray stands inside a box: from `near` to `far` along it, an empty span when it misses. */
interface Span {
  near: number;
  far: number;
}

/** The ray's span inside the box at `at` in `bounds`, packed min x, y, z then max x, y, z, written into `span`. */
const slab = (bounds: Float64Array, at: number, ray: Float64Array, span: Span): void => {
  let near = Number.NEGATIVE_INFINITY;
  let far = Number.POSITIVE_INFINITY;
  for (let axis = 0; axis < 3 && near <= far; axis++) {
    const start = ray[axis]!;
    const step = ray[3 + axis]!;
    const min = bounds[at + axis]!;
    const max = bounds[at + 3 + axis]!;
    if (step === 0) {
      if (start < min || start > max) {
        far = Number.NEGATIVE_INFINITY;
      }
      continue;
    }
    const a = (min - start) / step;
    const b = (max - start) / step;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  span.near = near;
  span.far = far;
};

/**
 * A body's own light-blocking geometry (`addSkyCellAnchors`, `own`), boxes in blocks, in a bounding-box tree built
 * once per body, so a ray tests only the boxes in branches it passes through near enough to matter. A branch's
 * bounds hold its boxes' exact coordinates, and rounding never moves a quotient past a larger one, so a ray that
 * enters a box enters every branch around it: what the tree skips could not have been the first entry.
 */
export class OwnGeometry {
  /** The boxes packed as `slab` reads them, each leaf's boxes together. */
  private readonly boxes: Float64Array;
  /** Each branch's bounds, packed as `boxes`; a branch's first child follows it. */
  private readonly bounds: Float64Array;
  /** Per branch: a leaf's first box and box count, or an inner branch's second child and 0. */
  private readonly links: Int32Array;
  private readonly pending: Int32Array;
  private readonly ray = new Float64Array(6);
  private readonly span: Span = { near: 0, far: 0 };

  constructor(boxes: readonly SkyBounds[]) {
    const packed: number[] = [];
    const bounds: number[] = [];
    const links: number[] = [];
    const branch = (group: SkyBounds[]): void => {
      const at = links.length / 2;
      const min = [0, 1, 2].map((axis) => Math.min(...group.map((box) => box.min[axis]!)));
      const max = [0, 1, 2].map((axis) => Math.max(...group.map((box) => box.max[axis]!)));
      bounds.push(...min, ...max);
      if (group.length <= LEAF_BOXES) {
        links.push(packed.length / 6, group.length);
        packed.push(...group.flatMap((box) => [...box.min, ...box.max]));
        return;
      }
      links.push(0, 0);
      const widest = [0, 1, 2].reduce((wide, next) =>
        max[next]! - min[next]! > max[wide]! - min[wide]! ? next : wide,
      );
      const centre = (box: SkyBounds): number => box.min[widest]! + box.max[widest]!;
      const sorted = [...group].sort((a, b) => centre(a) - centre(b));
      const half = Math.ceil(sorted.length / 2);
      branch(sorted.slice(0, half));
      links[at * 2] = links.length / 2;
      branch(sorted.slice(half));
    };
    if (boxes.length > 0) {
      branch([...boxes]);
    }
    this.boxes = Float64Array.from(packed);
    this.bounds = Float64Array.from(bounds);
    this.links = Int32Array.from(links);
    this.pending = new Int32Array(links.length / 2);
  }

  /**
   * How far along `direction` the ray from `origin` first enters a box ahead of it; boxes it starts in or on don't
   * count. An entry beyond `OWN_GEOMETRY_REACH` may read as none.
   */
  firstEntry(origin: Vector3, direction: Vector3): number {
    const { ray, span, bounds, links, boxes, pending } = this;
    origin.toArray(ray, 0);
    direction.toArray(ray, 3);
    let nearest = Number.POSITIVE_INFINITY;
    let waiting = links.length > 0 ? 1 : 0;
    pending[0] = 0;
    while (waiting > 0) {
      waiting -= 1;
      const at = pending[waiting]!;
      slab(bounds, at * 6, ray, span);
      const { near, far } = span;
      if (!(near <= far) || far <= ENTRY_EPSILON || near >= nearest || near > OWN_GEOMETRY_REACH) {
        continue;
      }
      const first = links[at * 2]!;
      const count = links[at * 2 + 1]!;
      if (count === 0) {
        pending[waiting] = first;
        pending[waiting + 1] = at + 1;
        waiting += 2;
        continue;
      }
      for (let box = first; box < first + count; box++) {
        slab(boxes, box * 6, ray, span);
        if (span.near > ENTRY_EPSILON && span.near <= span.far) {
          nearest = Math.min(nearest, span.near);
        }
      }
    }
    return nearest;
  }
}

/**
 * Gives a placed model's geometry a sky anchor per vertex: the vertex carried along its normal until the receiver's
 * step past it lands in a cell the sky field counts as open, as `addSkyAnchors` does for an envelope, so a body that
 * blocks sky light doesn't shade its own skin. `toWorld` places the geometry; `blocked` takes a cell in blocks.
 *
 * The search never passes the body's own geometry (`own`): an open cell beyond the roof is not the
 * sky a seat under it sees. A surface that finds no open cell before its own geometry or within reach samples where it
 * stands, short of that geometry, and reads the shade the body's cells carry.
 */
export const addSkyCellAnchors = (geometry: BufferGeometry, surroundings: SkySurroundings): void => {
  const { count } = geometry.getAttribute('position');
  const anchorer = skyCellAnchorer(geometry, surroundings);
  const anchors = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex++) {
    anchorer.write(vertex, anchors);
  }
  geometry.setAttribute(SKY_ANCHOR_ATTRIBUTE, new BufferAttribute(anchors, 3));
};

/** What a placed model's sky anchors are read from (`addSkyCellAnchors`). */
export interface SkySurroundings {
  readonly toWorld: Matrix4;
  readonly blocked: (x: number, y: number, z: number) => boolean;
  readonly own: Pick<OwnGeometry, 'firstEntry'>;
  readonly blockSize: number;
}

/** Slack round a changed region, in blocks, so rounding cannot put a surface that touches one outside it. */
const CONTACT = 1e-6;

/** Changed blockers and cells, in blocks, as `skyCellAnchorer`'s `meets` reads them. */
export const skyRegions = (regions: readonly SkyBounds[]): Float64Array =>
  Float64Array.from(
    regions.flatMap(({ min, max }) => [...min.map((value) => value - CONTACT), ...max.map((value) => value + CONTACT)]),
  );

/** `addSkyCellAnchors` one vertex at a time, for a caller that reads only some vertices again. */
export const skyCellAnchorer = (geometry: BufferGeometry, { toWorld, blocked, own, blockSize }: SkySurroundings) => {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const toLocal = toWorld.clone().invert();
  const normalToWorld = new Matrix3().getNormalMatrix(toWorld);
  const point = new Vector3();
  const direction = new Vector3();
  const probe = new Vector3();
  const ray = new Float64Array(6);
  const span: Span = { near: 0, far: 0 };
  const cast = (vertex: number): void => {
    point.fromBufferAttribute(position, vertex).applyMatrix4(toWorld).divideScalar(blockSize);
    direction.fromBufferAttribute(normal, vertex).applyMatrix3(normalToWorld).normalize();
  };
  return {
    /**
     * Whether anything `vertex`'s anchor is read from lies in `regions` (`skyRegions`): every probe and every entry
     * that counts is on its normal within `OWN_GEOMETRY_REACH`, so a change that stays off that segment keeps the
     * anchor.
     */
    meets(vertex: number, regions: Float64Array): boolean {
      cast(vertex);
      point.toArray(ray, 0);
      direction.toArray(ray, 3);
      for (let at = 0; at < regions.length; at += 6) {
        slab(regions, at, ray, span);
        if (span.near <= span.far && span.far >= 0 && span.near <= OWN_GEOMETRY_REACH) {
          return true;
        }
      }
      return false;
    },
    /** Writes `vertex`'s anchor into `anchors`, the whole geometry's. */
    write(vertex: number, anchors: Float32Array): void {
      cast(vertex);
      // The receiver samples a step past its anchor, so the sample must stop that step short of the body's geometry.
      const limit = own.firstEntry(point, direction) - SKY_RECEIVER_STEP;
      let moved = Math.min(0, limit);
      for (let reach = 0; reach <= CELL_EXIT_REACH && reach < limit; reach += CELL_EXIT_STEP) {
        probe
          .copy(direction)
          .multiplyScalar(reach + SKY_RECEIVER_STEP)
          .add(point);
        if (!blocked(Math.floor(probe.x), Math.floor(probe.y), Math.floor(probe.z))) {
          // The first open probe can sit on the boundary it crossed; half a step on keeps the sample inside the cell.
          moved = reach > 0 ? Math.min(reach + CELL_EXIT_STEP / 2, limit) : 0;
          break;
        }
      }
      point.addScaledVector(direction, moved);
      point
        .multiplyScalar(blockSize)
        .applyMatrix4(toLocal)
        .toArray(anchors, vertex * 3);
    },
  };
};

/** A copy of `material` that draws with the sky anchors its geometry carries. */
export const skyAnchoredCopy = <M extends Material>(material: M): M => {
  const copy = material.clone() as M;
  copy.defines = { ...material.defines, SKY_ANCHOR: '' };
  return copy;
};
