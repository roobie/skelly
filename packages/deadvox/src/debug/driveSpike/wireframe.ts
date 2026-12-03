import {
  BufferAttribute,
  BufferGeometry,
  LineBasicMaterial,
  LineSegments,
  Quaternion,
  type Scene,
  Vector3,
} from 'three';
import type { CarModel } from './carModel.ts';
import type { CarPose, SpikeWorld } from './spikeWorld.ts';
import {
  type HeightfieldPatch,
  RAMP_CELL_FLOATS,
  type RampPatch,
  rampTriangles,
  type SurfaceKind,
  type TerrainPatch,
  type VoxelPatch,
} from './terrainSurfaces.ts';

const CAR_COLOUR = 0xff_d0_30;
const VOXEL_COLOUR = 0x30_d0_ff;
const HEIGHTFIELD_COLOUR = 0xff_50_d0;
const RAMP_COLOUR = 0x70_ff_40;

/** Where lines are drawn above the surface they mark, so they do not sink into the terrain's own faces. */
const LIFT_METRES = 0.02;

const BOX_EDGES = [
  [0, 1],
  [1, 3],
  [3, 2],
  [2, 0],
  [4, 5],
  [5, 7],
  [7, 6],
  [6, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
] as const;

/** `corner & 1` picks x, `corner & 2` picks y and `corner & 4` picks z, so every box edge joins corners one bit apart. */
const cornerOf = (min: readonly number[], max: readonly number[], corner: number): [number, number, number] => [
  corner & 1 ? max[0]! : min[0]!,
  corner & 2 ? max[1]! : min[1]!,
  corner & 4 ? max[2]! : min[2]!,
];

/** A body-frame point in the world for a body at `pose`. */
const toWorld = ({ position, rotation: q }: CarPose, local: readonly [number, number, number]): number[] =>
  new Vector3(...local)
    .applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w))
    .add(new Vector3(position.x, position.y, position.z))
    .toArray();

const gridSegments = ({
  heights,
  rows,
  columns,
  spacingMetres: step,
  originX,
  originZ,
}: HeightfieldPatch): number[] => {
  const out: number[] = [];
  const at = (column: number, row: number) => [
    originX + column * step,
    heights[column * (rows + 1) + row]! + LIFT_METRES,
    originZ + row * step,
  ];
  for (let column = 0; column <= columns; column++) {
    for (let row = 0; row <= rows; row++) {
      if (column < columns) {
        out.push(...at(column, row), ...at(column + 1, row));
      }
      if (row < rows) {
        out.push(...at(column, row), ...at(column, row + 1));
      }
    }
  }
  return out;
};

/** The open top face of each voxel of `patch`; `present` holds every piece's cells, so a cell under another piece's is closed. */
const openTopSegments = (
  { cells, cellMetres: size }: VoxelPatch | RampPatch,
  present: ReadonlySet<string>,
): number[] => {
  const out: number[] = [];
  for (let i = 0; i < cells.length; i += 3) {
    const [x, y, z] = [cells[i]!, cells[i + 1]!, cells[i + 2]!];
    if (present.has(`${x},${y + 1},${z}`)) {
      continue;
    }
    const [x0, x1, z0, z1] = [x * size, (x + 1) * size, z * size, (z + 1) * size];
    const top = (y + 1) * size + LIFT_METRES;
    out.push(x0, top, z0, x1, top, z0, x1, top, z0, x1, top, z1, x1, top, z1, x0, top, z1, x0, top, z1, x0, top, z0);
  }
  return out;
};

/** The sloped face of each ramp cell, its two triangles outlined above the surface like the voxel tops. */
const rampSegments = (patch: RampPatch): number[] => {
  const out: number[] = [];
  for (let at = 0; at < patch.ramps.length; at += RAMP_CELL_FLOATS) {
    for (const triangle of rampTriangles(patch, at)) {
      const corners = [0, 1, 2].map((corner) => [
        triangle[corner * 3]!,
        triangle[corner * 3 + 1]! + LIFT_METRES,
        triangle[corner * 3 + 2]!,
      ]);
      for (let edge = 0; edge < 3; edge++) {
        out.push(...corners[edge]!, ...corners[(edge + 1) % 3]!);
      }
    }
  }
  return out;
};

const cellsOf = (patches: readonly TerrainPatch[]): Set<string> => {
  const present = new Set<string>();
  for (const patch of patches) {
    if (patch.kind !== 'heightfield') {
      for (let i = 0; i < patch.cells.length; i += 3) {
        present.add(`${patch.cells[i]},${patch.cells[i + 1]},${patch.cells[i + 2]}`);
      }
    }
  }
  return present;
};

/** The outlines of the patches' top surface: heightfield grid lines, the open top face of each voxel, and each ramp cell's slope. */
const patchSegments = (patches: readonly TerrainPatch[]): Float32Array => {
  const present = cellsOf(patches);
  return Float32Array.from(
    patches.flatMap((patch) => {
      if (patch.kind === 'heightfield') {
        return gridSegments(patch);
      }
      const tops = openTopSegments(patch, present);
      return patch.kind === 'ramps' ? [...tops, ...rampSegments(patch)] : tops;
    }),
  );
};

const colourOf = (kind: SurfaceKind) =>
  ({ voxels: VOXEL_COLOUR, heightfield: HEIGHTFIELD_COLOUR, ramps: RAMP_COLOUR })[kind];

const lines = (colour: number) => {
  const geometry = new BufferGeometry();
  const object = new LineSegments(geometry, new LineBasicMaterial({ color: colour, depthTest: false }));
  object.renderOrder = 1000;
  object.frustumCulled = false;
  return object;
};

/** Rewrites the lines in place while they fit the buffer, so a line set redrawn every frame allocates no GPU buffer. */
const setPositions = (object: LineSegments, positions: Float32Array): void => {
  const { geometry } = object;
  const held = geometry.getAttribute('position') as BufferAttribute | undefined;
  if (held && held.array.length >= positions.length) {
    (held.array as Float32Array).set(positions);
    held.needsUpdate = true;
  } else {
    geometry.dispose();
    geometry.setAttribute('position', new BufferAttribute(positions.slice(), 3));
  }
  geometry.setDrawRange(0, positions.length / 3);
};

/** The car's collider boxes and the terrain under it, drawn as lines in the game's scene. */
export class SpikeWireframe {
  private readonly car = lines(CAR_COLOUR);
  private readonly ground = lines(VOXEL_COLOUR);
  private drawn: SpikeWorld | undefined;
  private drawnRevision: number | undefined;

  private readonly scene: Scene;

  constructor(scene: Scene) {
    this.scene = scene;
    scene.add(this.car, this.ground);
  }

  get shown(): boolean {
    return this.car.visible;
  }

  set shown(shown: boolean) {
    this.car.visible = shown;
    this.ground.visible = shown;
  }

  /** Hidden lines are not rebuilt either, so a performance recording without them measures none of their cost. */
  update(model: CarModel | undefined, pose: CarPose | undefined, world: SpikeWorld | undefined): void {
    if (!this.shown) {
      return;
    }
    if (world !== this.drawn || world?.terrainRevision !== this.drawnRevision) {
      this.drawn = world;
      this.drawnRevision = world?.terrainRevision;
      setPositions(this.ground, world ? patchSegments(world.terrainPatches()) : new Float32Array());
      (this.ground.material as LineBasicMaterial).color.set(world ? colourOf(world.surface) : VOXEL_COLOUR);
    }
    if (!(model && pose)) {
      setPositions(this.car, new Float32Array());
      return;
    }
    const out: number[] = [];
    for (const { min, max } of model.boxes) {
      for (const [from, to] of BOX_EDGES) {
        out.push(...toWorld(pose, cornerOf(min, max, from)), ...toWorld(pose, cornerOf(min, max, to)));
      }
    }
    setPositions(this.car, Float32Array.from(out));
  }

  dispose(): void {
    for (const object of [this.car, this.ground]) {
      this.scene.remove(object);
      object.geometry.dispose();
      (object.material as LineBasicMaterial).dispose();
    }
  }
}
