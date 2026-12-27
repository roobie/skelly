import type { FurnitureDef } from '@skelly/engine/content';
import type { SkyVolume } from '@skelly/engine/internal/core/skylight.ts';
import type { SkyBounds } from '@skelly/engine/sky';
import { sampleSky } from '@skelly/engine/sky';
import { BLOCK_SIZE, type BlockEntity, type Vec3 } from '@skelly/engine/world';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Matrix3,
  Matrix4,
  Mesh,
  type MeshLambertMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { expect, it } from 'vitest';
import { FurnitureMeshes } from '../src/render/furniture.ts';
import { addSkyCellAnchors, OwnGeometry, SKY_ANCHOR_ATTRIBUTE } from '../src/render/skyAnchor.ts';
import { blockedBy, type Lighting, relight } from '../src/render/vehicleRelight.ts';

// A slim shaft and a crossarm standing in a wide envelope: the shaft's faces are set back from the envelope's
// edge by more than the half block the receiver steps out along its normal.
const pole = {
  id: 'fixture_pole',
  name: 'Fixture pole',
  size: [4, 8, 4],
  color: '#6b5a47',
  shape: [
    { position: [1.5, 0, 1.5], size: [1, 8, 1] },
    { position: [0, 6, 1.2], size: [4, 0.5, 1.6], color: '#5a4c3b' },
  ],
} as unknown as FurnitureDef;
const origin: Vec3 = [3, 1, 3];
const entity: BlockEntity = {
  uid: 1,
  type: pole.id,
  origin,
  pos: origin,
  size: pole.size as Vec3,
  facing: 'n',
  carried: false,
  searched: false,
  open: false,
};

/**
 * Open sky everywhere except the piece's whole envelope: darker than the transport leaves a shaped piece, which blocks
 * light only where it is drawn, so the receiver passes however its drawn blocks fall.
 */
const skyAroundPiece = (): SkyVolume => {
  const size: Vec3 = [12, 12, 12];
  const [sx, sy, sz] = size;
  const [ox, oy, oz] = origin;
  const [w, h, d] = entity.size;
  const light = new Uint8Array(sx * sy * sz).fill(255);
  for (let y = oy; y < oy + h; y++) {
    for (let z = oz; z < oz + d; z++) {
      for (let x = ox; x < ox + w; x++) {
        light[x + sx * (z + sz * y)] = 0;
      }
    }
  }
  return { min: [0, 0, 0], max: size, size, light, unfurnished: light };
};

it('lights every upward and sideways face of a shaped piece set back inside its envelope', () => {
  const mesh = new FurnitureMeshes(BLOCK_SIZE).pieceMesh(entity, pole) as Mesh;
  const material = mesh.material as MeshLambertMaterial;
  const { geometry } = mesh;
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  // The receiver patch (render/skylight.ts) samples from the anchor only when the material defines SKY_ANCHOR.
  const from =
    material.defines && 'SKY_ANCHOR' in material.defines ? geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE) : position;
  expect(from, 'anchored material needs the anchor attribute').toBeDefined();
  const sky = skyAroundPiece();
  const base = mesh.position.toArray().map((value) => value / BLOCK_SIZE);
  let sampled = 0;
  for (let vertex = 0; vertex < position.count; vertex++) {
    if (normal.getY(vertex) < -0.5) {
      continue;
    }
    // A side face is sampled at its middle height, not at the envelope's top or bottom corners, where the
    // interpolation between a blocked and an open cell would hide a blocked sample.
    const middle = Math.abs(normal.getY(vertex)) < 0.5;
    const point: Vec3 = [
      base[0]! + from!.getX(vertex) + normal.getX(vertex) * 0.5,
      middle ? base[1]! + entity.size[1] / 2 : base[1]! + from!.getY(vertex) + normal.getY(vertex) * 0.5,
      base[2]! + from!.getZ(vertex) + normal.getZ(vertex) * 0.5,
    ];
    expect(sampleSky(sky, point)).toBeGreaterThanOrEqual(0.5);
    sampled += 1;
  }
  expect(sampled).toBeGreaterThan(0);
});

/** The vertices whose receiver, stepping half a block out along the normal from its anchor, lands in a blocked cell. */
const blockedSamples = (
  geometry: BoxGeometry,
  toWorld: Matrix4,
  blocked: (x: number, y: number, z: number) => boolean,
  blockSize: number,
): string[] => {
  addSkyCellAnchors(geometry, { toWorld, blocked, own: new OwnGeometry([]), blockSize });
  const anchor = geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE)!;
  const normal = geometry.getAttribute('normal');
  const normalToWorld = new Matrix3().getNormalMatrix(toWorld);
  const found: string[] = [];
  for (let vertex = 0; vertex < anchor.count; vertex++) {
    const step = new Vector3().fromBufferAttribute(normal, vertex).applyMatrix3(normalToWorld).normalize();
    const sample = new Vector3()
      .fromBufferAttribute(anchor, vertex)
      .applyMatrix4(toWorld)
      .divideScalar(blockSize)
      .addScaledVector(step, 0.5);
    const cell = sample.toArray().map(Math.floor) as Vec3;
    if (blocked(...cell)) {
      found.push(`vertex ${vertex} samples blocked cell ${cell}`);
    }
  }
  return found;
};

it('samples a placed body from open cells outside the cells it blocks, turned and mirrored as it stands', () => {
  // A body set back inside a 3 x 2 x 3 block of blocked cells by more than the receiver's half-block step.
  const blocked = (x: number, y: number, z: number) => x >= 0 && x < 3 && y >= 0 && y < 2 && z >= 0 && z < 3;
  const toWorld = new Matrix4().compose(
    new Vector3(0.75, 0.5, 0.75),
    new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2),
    new Vector3(-1, 1, 1),
  );
  expect(blockedSamples(new BoxGeometry(0.75, 0.75, 0.5), toWorld, blocked, 0.5)).toEqual([]);
});

it('steps a surface in an open cell past blocked cells its normal meets within the receiver step', () => {
  // A plate whose top face lies in an open cell, a fifth of a block under a layer of blocked cells.
  const blocked = (x: number, y: number, z: number) => x >= 0 && x < 3 && y === 1 && z >= 0 && z < 3;
  const toWorld = new Matrix4().makeTranslation(0.75, 0.35, 0.75);
  expect(blockedSamples(new BoxGeometry(1, 0.1, 1), toWorld, blocked, 0.5)).toEqual([]);
});

/** Own geometry as testing every box on the ray reads it: the nearest entry ahead of the origin. */
const everyBox = (boxes: readonly SkyBounds[]): Pick<OwnGeometry, 'firstEntry'> => ({
  firstEntry: (from, direction) =>
    Math.min(
      Number.POSITIVE_INFINITY,
      ...boxes.map(({ min, max }) => {
        const [near, far] = [0, 1, 2].reduce(
          ([enter, leave], axis) => {
            const [start, step] = [from.getComponent(axis), direction.getComponent(axis)];
            if (step === 0) {
              return start < min[axis]! || start > max[axis]! ? [1, 0] : [enter, leave];
            }
            const [a, b] = [(min[axis]! - start) / step, (max[axis]! - start) / step];
            return [Math.max(enter, Math.min(a, b)), Math.min(leave, Math.max(a, b))];
          },
          [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
        );
        return near > 1e-4 && near <= far ? near : Number.POSITIVE_INFINITY;
      }),
    ),
});

it('stops a search at own geometry met just past its reach exactly as testing every box does', () => {
  // A surface searching along +x through blocked cells finds cell 3 open at its last steps, while its own box,
  // entered just past the search's reach, still cuts the sample short.
  const blocked = (x: number) => x < 3;
  const box = { min: [3.15, -1, -1] as Vec3, max: [4, 1, 1] as Vec3 };
  const surface = () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0.6, 0, 0]), 3));
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array([1, 0, 0]), 3));
    return geometry;
  };
  const anchorWith = (own: Pick<OwnGeometry, 'firstEntry'>) => {
    const geometry = surface();
    addSkyCellAnchors(geometry, { toWorld: new Matrix4(), blocked, own, blockSize: 1 });
    return [...geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE).array];
  };
  const exact = anchorWith(everyBox([box]));

  expect(exact, 'own geometry stops this search').not.toEqual(anchorWith(everyBox([])));
  expect(anchorWith(new OwnGeometry([box]))).toEqual(exact);
});

it('keeps one upload range that still covers an earlier one a mesh out of sight never uploaded', () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([0.6, 0, 0, 0.6, 10, 0]), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array([1, 0, 0, 1, 0, 0]), 3));
  const attribute = new BufferAttribute(new Float32Array(6), 3);
  geometry.setAttribute(SKY_ANCHOR_ATTRIBUTE, attribute);
  attribute.addUpdateRange(3, 3);
  const poses = new Map([['receiver', { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] } as const]]);
  const lit = (cells: readonly Vec3[]): Lighting => ({ poses, boxes: new Map([['receiver', []]]), cells });
  // The claimed cell is in front of the first vertex only, so the second is not read again.
  const run = relight([{ fittingId: 'receiver', mesh: new Mesh(geometry), chain: [] }], lit([]), lit([[1, 0, 0]]), 1);
  while (!run.next().done) {
    // Work to the end.
  }

  expect(attribute.updateRanges).toEqual([{ start: 0, count: 6 }]);
});

/** A cell or box beside the ray: what it takes to change nothing about the receiver. */
const aside: SkyBounds = { min: [0, 5, 0], max: [1, 6, 1] };

/** Past the search's reach, yet near enough that the sample stops short of it (the case above). */
const pastReach: SkyBounds = { min: [3.15, -1, -1], max: [4, 1, 1] };
/** A box the ray runs along a face of. */
const grazed: SkyBounds = { min: [1.5, 0, -1], max: [2, 1, 1] };
const row = (length: number): Vec3[] => Array.from({ length }, (_, x) => [x, 0, 0]);

it.each([
  { change: 'a blocker that is gone', from: [pastReach], to: [], cells: [row(3), row(3)] },
  { change: 'a new blocker inside the same cells', from: [], to: [pastReach], cells: [row(3), row(3)] },
  { change: 'a new blocker the surface runs along', from: [], to: [grazed], cells: [row(3), row(3)] },
  { change: 'a newly claimed cell no blocker reaches', from: [aside], to: [aside], cells: [row(1), row(2)] },
])('relights a surface that stays put for $change', ({ from, to, cells }) => {
  const identity = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] } as const;
  const poses = new Map([['receiver', identity]]);
  const lighting = (boxes: readonly SkyBounds[], claimed: readonly Vec3[]): Lighting => ({
    poses,
    boxes: new Map([['receiver', boxes]]),
    cells: claimed,
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([0.6, 0, 0]), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array([1, 0, 0]), 3));
  const anchorsUnder = ({ boxes, cells: claimed }: Lighting) => {
    const copy = geometry.clone();
    addSkyCellAnchors(copy, {
      toWorld: new Matrix4(),
      blocked: blockedBy(claimed),
      own: new OwnGeometry([...boxes.values()].flat()),
      blockSize: 1,
    });
    return copy.getAttribute(SKY_ANCHOR_ATTRIBUTE) as BufferAttribute;
  };
  const was = lighting(from, cells[0]!);
  const now = lighting(to, cells[1]!);
  const drawn = anchorsUnder(was);
  geometry.setAttribute(SKY_ANCHOR_ATTRIBUTE, drawn);
  const mesh = new Mesh(geometry);
  const run = relight([{ fittingId: 'receiver', mesh, chain: [] }], was, now, 1);
  const fresh = [...anchorsUnder(now).array];
  expect(fresh, 'the change moves this anchor').not.toEqual([...drawn.array]);

  while (!run.next().done) {
    // Runs to the end.
  }

  expect([...drawn.array]).toEqual(fresh);
});

it("never carries a surface's sky sample past its own body's geometry", () => {
  // A cabin of blocked cells three layers high under a thin roof panel, and a seat whose top lies in the top layer:
  // the open cell above the roof is within reach, but the seat sees the roof, not that sky.
  const blocked = (x: number, y: number, z: number) => x >= 0 && x < 4 && y >= 0 && y < 3 && z >= 0 && z < 4;
  const roof = { min: [0, 2.75, 0] as Vec3, max: [4, 2.875, 4] as Vec3 };
  const seat = new BoxGeometry(1, 0.2, 1);
  const toWorld = new Matrix4().makeTranslation(1, 1, 1);
  addSkyCellAnchors(seat, { toWorld, blocked, own: new OwnGeometry([roof]), blockSize: 0.5 });
  const anchor = seat.getAttribute(SKY_ANCHOR_ATTRIBUTE)!;
  const normal = seat.getAttribute('normal');
  const samples: number[] = [];
  for (let vertex = 0; vertex < anchor.count; vertex++) {
    if (normal.getY(vertex) > 0.5) {
      samples.push(new Vector3().fromBufferAttribute(anchor, vertex).applyMatrix4(toWorld).y / 0.5 + 0.5);
    }
  }
  expect(samples.length).toBeGreaterThan(0);
  for (const height of samples) {
    expect(height).toBeLessThan(roof.min[1]);
  }
});
