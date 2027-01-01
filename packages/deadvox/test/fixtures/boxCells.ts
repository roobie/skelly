import type { BlockBox, Vec3 } from '@skelly/engine/world';

/** Every cell a stamp's boxes write, in their order, so a later box's block is the one that stands. */
export function* boxCells(boxes: readonly BlockBox[]): Generator<{ cell: Vec3; block: number }> {
  for (const { min, max, block } of boxes) {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    for (let x = x0; x < x1; x++) {
      for (let y = y0; y < y1; y++) {
        for (let z = z0; z < z1; z++) {
          yield { cell: [x, y, z], block };
        }
      }
    }
  }
}
