import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments, type Scene } from 'three';
import type { CarModel } from './carModel.ts';
import type { CarPose } from './spikeWorld.ts';
import type { HeightfieldPatch, TerrainPatch, VoxelPatch } from './terrainSurfaces.ts';

const CAR_COLOUR = 0xff_d0_30;
const VOXEL_COLOUR = 0x30_d0_ff;
const HEIGHTFIELD_COLOUR = 0xff_50_d0;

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
const toWorld = ({ position, rotation: q }: CarPose, [x, y, z]: readonly [number, number, number]) => {
  const tx = 2 * (q.y * z - q.z * y);
  const ty = 2 * (q.z * x - q.x * z);
  const tz = 2 * (q.x * y - q.y * x);
  return [
    position.x + x + q.w * tx + (q.y * tz - q.z * ty),
    position.y + y + q.w * ty + (q.z * tx - q.x * tz),
    position.z + z + q.w * tz + (q.x * ty - q.y * tx),
  ] as const;
};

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

const openTopSegments = ({ cells, cellMetres: size }: VoxelPatch): number[] => {
  const out: number[] = [];
  const present = new Set<string>();
  for (let i = 0; i < cells.length; i += 3) {
    present.add(`${cells[i]},${cells[i + 1]},${cells[i + 2]}`);
  }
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

/** The outlines of a patch's top surface: heightfield grid lines, or the open top face of each voxel. */
export const patchSegments = (patch: TerrainPatch): Float32Array =>
  Float32Array.from(patch.kind === 'heightfield' ? gridSegments(patch) : openTopSegments(patch));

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

/** The car's collider boxes and the terrain patch under it, drawn as lines in the game's scene. */
export class SpikeWireframe {
  private readonly car = lines(CAR_COLOUR);
  private readonly ground = lines(VOXEL_COLOUR);
  private drawn: TerrainPatch | undefined;

  private readonly scene: Scene;

  constructor(scene: Scene) {
    this.scene = scene;
    scene.add(this.car, this.ground);
  }

  update(model: CarModel | undefined, pose: CarPose | undefined, patch: TerrainPatch | undefined): void {
    if (patch !== this.drawn) {
      this.drawn = patch;
      setPositions(this.ground, patch ? patchSegments(patch) : new Float32Array());
      (this.ground.material as LineBasicMaterial).color.set(
        patch?.kind === 'heightfield' ? HEIGHTFIELD_COLOUR : VOXEL_COLOUR,
      );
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
