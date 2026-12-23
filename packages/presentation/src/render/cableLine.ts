import type { Vec3 } from '@skelly/engine/world';
import { BufferAttribute, BufferGeometry, type Material, Mesh } from 'three';
import { CABLE_POINTS, CABLE_SEGMENTS, type CableSpan, cableCurve } from './cableCurve.ts';

/** How many flat sides a cable's round is drawn with. */
const SIDES = 5;
const ROUND = Array.from({ length: SIDES }, (_, side) => {
  const angle = (side / SIDES) * Math.PI * 2;
  return [Math.cos(angle), Math.sin(angle)] as const;
});

const tubeIndex = (): number[] => {
  const index: number[] = [];
  for (let ring = 0; ring < CABLE_SEGMENTS; ring += 1) {
    for (let side = 0; side < SIDES; side += 1) {
      const next = (side + 1) % SIDES;
      const [a, b] = [ring * SIDES + side, ring * SIDES + next];
      index.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
    }
  }
  return index;
};

/** One drawn cable. Its buffers keep their size, so another span or another cable reuses them in place. */
export class CableLine {
  readonly mesh: Mesh<BufferGeometry, Material>;
  private readonly points = new Float32Array(CABLE_POINTS * 3);
  private readonly position = new BufferAttribute(new Float32Array(CABLE_POINTS * SIDES * 3), 3);
  private readonly normal = new BufferAttribute(new Float32Array(CABLE_POINTS * SIDES * 3), 3);

  constructor(material: Material) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('normal', this.normal);
    geometry.setIndex(tubeIndex());
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'cable-line';
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
  }

  /** Redraws the line for a span; ends that coincide draw nothing. */
  draw(span: CableSpan): void {
    this.mesh.visible = cableCurve(span, this.points);
    if (this.mesh.visible) {
      this.sweep(span.from, span.to, span.thickness / 2);
    }
  }

  /** A cable hangs in one upright plane, so every ring shares that plane's normal and the tube never twists. */
  private sweep(from: Readonly<Vec3>, to: Readonly<Vec3>, radius: number): void {
    const { points, position, normal } = this;
    const across = Math.hypot(to[0] - from[0], to[2] - from[2]);
    const [sideX, sideZ] = across > 0 ? [(from[2] - to[2]) / across, (to[0] - from[0]) / across] : [1, 0];
    for (let ring = 0; ring < CABLE_POINTS; ring += 1) {
      const before = Math.max(0, ring - 1) * 3;
      const after = Math.min(CABLE_SEGMENTS, ring + 1) * 3;
      const [tx, ty, tz] = [0, 1, 2].map((axis) => points[after + axis]! - points[before + axis]!) as Vec3;
      const along = Math.hypot(tx, ty, tz) || 1;
      // The plane's normal crossed with the way along the cable: the third axis of the ring's frame.
      const upX = (-sideZ * ty) / along;
      const upY = (sideZ * tx - sideX * tz) / along;
      const upZ = (sideX * ty) / along;
      for (const [side, [cos, sin]] of ROUND.entries()) {
        const [nx, ny, nz] = [upX * cos + sideX * sin, upY * cos, upZ * cos + sideZ * sin];
        const vertex = ring * SIDES + side;
        normal.setXYZ(vertex, nx, ny, nz);
        const [px, py, pz] = [points[ring * 3]!, points[ring * 3 + 1]!, points[ring * 3 + 2]!];
        position.setXYZ(vertex, px + nx * radius, py + ny * radius, pz + nz * radius);
      }
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
    this.mesh.geometry.computeBoundingSphere();
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}
