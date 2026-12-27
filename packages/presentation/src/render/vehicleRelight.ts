/**
 * Brings a drawn vehicle's sky anchors up to date after its parts change pose, in runs small enough to spread over
 * frames. The anchors stay as they were until the whole build's are ready, so a frame never draws a mesh lit half as
 * it was and half as it is.
 */

import type { SkyBounds } from '@skelly/engine/sky';
import { blockingBoxes, type VehicleOccupancy, type VehiclePartProjection } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { Box3, type BufferAttribute, type BufferGeometry, Matrix4, type Mesh, Object3D, Vector3 } from 'three';
import { OWN_GEOMETRY_REACH, OwnGeometry, SKY_ANCHOR_ATTRIBUTE, skyCellAnchorer, skyRegions } from './skyAnchor.ts';

type PartPose = VehiclePartProjection['pose'];

/** What a build's anchors are read from, beyond its geometry: values only, so it holds as the build changes. */
export interface Lighting {
  /** Each fitting's saved pose. */
  readonly poses: ReadonlyMap<string, PartPose>;
  /** Each fitting's light-blocking boxes, in blocks. */
  readonly boxes: ReadonlyMap<string, readonly SkyBounds[]>;
  /** The cells the build blocks on the light channel. */
  readonly cells: readonly Readonly<Vec3>[];
}

/** One drawn mesh of a build, as the anchors place it. */
export interface Surface {
  readonly fittingId: string;
  readonly mesh: Mesh;
  /** The local matrices from the fitting's posing group, outermost first, down to the mesh. */
  readonly chain: readonly Matrix4[];
}

/** Vertices tested or read again between two chances to stop. */
const RUN = 128;
/** A mesh near more changed regions than this is read again whole, which costs less than testing against each. */
const MANY_REGIONS = 64;

export const lightingOf = (
  id: number,
  parts: readonly VehiclePartProjection[],
  light: VehicleOccupancy,
  blockSize: number,
): Lighting => ({
  poses: new Map(parts.map(({ fittingId, pose }) => [fittingId, pose])),
  boxes: new Map(
    parts.map((part) => [
      part.fittingId,
      (light.shareOf(part) > 0 ? blockingBoxes(part) : []).map(({ min, max }) => ({
        min: min.map((value) => value / blockSize) as Vec3,
        max: max.map((value) => value / blockSize) as Vec3,
      })),
    ]),
  ),
  cells: light.cellsOf(id),
});

/** Whether a cell is among `cells`, answered from a grid over their bounds. */
export const blockedBy = (cells: readonly Readonly<Vec3>[]): ((x: number, y: number, z: number) => boolean) => {
  if (cells.length === 0) {
    return () => false;
  }
  const low = [0, 1, 2].map((axis) => Math.min(...cells.map((cell) => cell[axis]!))) as Vec3;
  const [sx, sy, sz] = [0, 1, 2].map((axis) => Math.max(...cells.map((cell) => cell[axis]!)) - low[axis]! + 1) as Vec3;
  const grid = new Uint8Array(sx * sy * sz);
  for (const [x, y, z] of cells) {
    grid[x - low[0] + sx * (y - low[1] + sy * (z - low[2]))] = 1;
  }
  return (x, y, z) => {
    const [i, j, k] = [x - low[0], y - low[1], z - low[2]];
    return i >= 0 && i < sx && j >= 0 && j < sy && k >= 0 && k < sz && grid[i + sx * (j + sy * k)] === 1;
  };
};

export const samePose = (a: PartPose, b: PartPose): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The blockers that differ, old and new alike, and the cells claimed by one side only. */
const changedRegions = (from: Lighting, to: Lighting): SkyBounds[] => {
  const boxes = [...to.boxes].flatMap(([fittingId, now]) => {
    const was = from.boxes.get(fittingId)!;
    return JSON.stringify(was) === JSON.stringify(now) ? [] : [...was, ...now];
  });
  const [wasBlocked, isBlocked] = [blockedBy(from.cells), blockedBy(to.cells)];
  const cells = [
    ...from.cells.filter((cell) => !isBlocked(...cell)),
    ...to.cells.filter((cell) => !wasBlocked(...cell)),
  ].map(([x, y, z]) => ({ min: [x, y, z] as Vec3, max: [x + 1, y + 1, z + 1] as Vec3 }));
  return [...boxes, ...cells];
};

/**
 * Where a surface stands with its fitting saved at `pose`, composed in the order three.js composes a fresh drawing's,
 * so a probe on a cell's face falls the same side. The drawn nodes are not read: a swing or a carry may have them.
 */
const parkedMatrix = ({ rotation: r, translation: t }: PartPose, chain: readonly Matrix4[]): Matrix4 => {
  const posed = new Object3D();
  new Matrix4()
    .set(r[0], r[1], r[2], t[0], r[3], r[4], r[5], t[1], r[6], r[7], r[8], t[2], 0, 0, 0, 1)
    .decompose(posed.position, posed.quaternion, posed.scale);
  posed.updateMatrix();
  return chain.reduce((world, local) => world.multiply(local), posed.matrix);
};

/** The regions any of the mesh's vertices could look into. */
const regionsNear = (
  geometry: BufferGeometry,
  toWorld: Matrix4,
  regions: readonly SkyBounds[],
  blockSize: number,
): SkyBounds[] => {
  if (!geometry.boundingBox) {
    geometry.computeBoundingBox();
  }
  const bounds = new Box3().copy(geometry.boundingBox!).applyMatrix4(toWorld);
  bounds.min.divideScalar(blockSize).subScalar(OWN_GEOMETRY_REACH);
  bounds.max.divideScalar(blockSize).addScalar(OWN_GEOMETRY_REACH);
  return regions.filter((region) =>
    bounds.intersectsBox(new Box3(new Vector3(...region.min), new Vector3(...region.max))),
  );
};

/** A mesh's anchors read again but not yet written, from vertex `first` to `last`. */
interface Staged {
  readonly attribute: BufferAttribute;
  readonly values: Float32Array;
  readonly first: number;
  last: number;
}

/**
 * Reads again the vertices of one mesh that `dirty` picks, into a copy of its anchors. `run` counts the vertices seen
 * since the last yield, across meshes, so a mesh too small to fill a run does not end one.
 */
function* reread(
  attribute: BufferAttribute,
  anchorer: ReturnType<typeof skyCellAnchorer>,
  dirty: (vertex: number) => boolean,
  run: { seen: number },
): Generator<undefined, Staged | undefined> {
  let staged: Staged | undefined;
  for (let vertex = 0; vertex < attribute.count; vertex++) {
    if (dirty(vertex)) {
      staged ??= { attribute, values: Float32Array.from(attribute.array), first: vertex, last: vertex };
      staged.last = vertex;
      anchorer.write(vertex, staged.values);
    }
    run.seen += 1;
    if (run.seen === RUN) {
      run.seen = 0;
      yield;
    }
  }
  return staged;
}

const publish = ({ attribute, values, first, last }: Staged): void => {
  const [start, end] = [first * 3, (last + 1) * 3];
  (attribute.array as Float32Array).set(values.subarray(start, end), start);
  // three.js clears the ranges only when it uploads, so a mesh out of sight would gather one per publication.
  const pending = attribute.updateRanges;
  const low = Math.min(start, ...pending.map((range) => range.start));
  const high = Math.max(end, ...pending.map((range) => range.start + range.count));
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(low, high - low);
  attribute.needsUpdate = true;
};

/**
 * Reads again, against `to`, each anchor that could differ from the one read against `from`: every vertex of a fitting
 * that changed pose, and of the rest those that look into a changed region. It yields between runs, and writes the
 * meshes' anchors only in its last one.
 */
export function* relight(
  surfaces: readonly Surface[],
  from: Lighting,
  to: Lighting,
  blockSize: number,
): Generator<undefined, void> {
  const regions = changedRegions(from, to);
  const blocked = blockedBy(to.cells);
  const own = new OwnGeometry([...to.boxes.values()].flat());
  const staged: Staged[] = [];
  const run = { seen: 0 };
  yield;
  for (const { fittingId, mesh, chain } of surfaces) {
    const pose = to.poses.get(fittingId)!;
    const moved = !samePose(from.poses.get(fittingId)!, pose);
    const toWorld = parkedMatrix(pose, chain);
    const near = moved ? [] : regionsNear(mesh.geometry, toWorld, regions, blockSize);
    if (!moved && near.length === 0) {
      continue;
    }
    const anchorer = skyCellAnchorer(mesh.geometry, { toWorld, blocked, own, blockSize });
    const packed = skyRegions(near);
    const dirty = moved || near.length > MANY_REGIONS ? () => true : (vertex: number) => anchorer.meets(vertex, packed);
    const attribute = mesh.geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE) as BufferAttribute;
    const read = yield* reread(attribute, anchorer, dirty, run);
    if (read) {
      staged.push(read);
    }
  }
  for (const read of staged) {
    publish(read);
  }
}
