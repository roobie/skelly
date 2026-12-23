import { describe, expect, it } from 'vitest';
import { CABLE_POINTS, type CableSpan, cableCurve, cableGround } from '../src/render/cableCurve.ts';

const BLOCK = 0.5;
const flat = (solid: (x: number, y: number, z: number) => boolean) =>
  cableGround({ blockSize: BLOCK, isSolid: solid, floor: ([, y]) => y });
const chasm = flat(() => false);

const drawn = (span: Omit<CableSpan, 'thickness' | 'ground'> & Partial<CableSpan>) => {
  const points = new Float32Array(CABLE_POINTS * 3);
  const any = cableCurve({ thickness: 0.02, ground: chasm, ...span }, points);
  const at = Array.from({ length: CABLE_POINTS }, (_, index) => [...points.slice(index * 3, index * 3 + 3)]);
  return { any, at: at as [number, number, number][] };
};
const lengthOf = (at: readonly (readonly number[])[]) =>
  at.slice(1).reduce((sum, [x, y, z], index) => {
    const [px, py, pz] = at[index]!;
    return sum + Math.hypot(x! - px!, y! - py!, z! - pz!);
  }, 0);

describe('a drawn cable', () => {
  it('hangs at its own length between ends at different heights', () => {
    const { at } = drawn({ from: [0, 3, 0], to: [4, 5, 3], length: 9 });
    expect(at[0]).toEqual([0, 3, 0]);
    expect(at.at(-1)).toEqual([4, 5, 3]);
    expect(lengthOf(at)).toBeCloseTo(9, 1);
    expect(Math.min(...at.map(([, y]) => y))).toBeLessThan(3);
  });

  it.each([
    ['at its length', 5],
    ['a hair longer than its span', 5 * (1 + 1e-12)],
    ['pulled past its length', 3],
  ])('draws a taut span straight: %s', (_name, length) => {
    const { at } = drawn({ from: [0, 0, 0], to: [4, 3, 0], length });
    for (const [x, y] of at) {
      expect(y).toBeCloseTo((x * 3) / 4, 4);
    }
  });

  it('hangs a vertical span straight down', () => {
    const { any, at } = drawn({ from: [1, 4, 1], to: [1, 1, 1], length: 30 });
    expect(any).toBe(true);
    expect(at.every(([x, , z]) => x === 1 && z === 1)).toBe(true);
    expect(lengthOf(at)).toBeCloseTo(3, 4);
  });

  it('draws nothing between ends that coincide', () => {
    expect(drawn({ from: [1, 1, 1], to: [1, 1, 1], length: 30 }).any).toBe(false);
  });

  it('lies on the ground and over a step in it without cutting into either', () => {
    const step = (x: number) => (x >= 4 && x < 6 ? 2 : 1);
    const { at } = drawn({
      from: [0.25, 1.2, 0.25],
      to: [5.75, 1.2, 0.25],
      length: 30,
      ground: flat((x, y) => y < step(x)),
    });
    const inner = at.slice(1, -1);
    // Every straight piece is checked along its way, not only at its points.
    for (const [index, [x, y]] of inner.slice(1).entries()) {
      const [px, py] = inner[index]!;
      for (const share of [0, 0.25, 0.5, 0.75, 1]) {
        const cell = Math.floor((px + (x - px) * share) / BLOCK);
        expect(py + (y - py) * share).toBeGreaterThanOrEqual(step(cell) * BLOCK);
      }
    }
    expect(Math.min(...inner.map(([, y]) => y))).toBeCloseTo(BLOCK + 0.01, 4);
  });

  it('runs through a wall at the floor rather than over it', () => {
    const { at } = drawn({
      from: [0.25, 1, 0.25],
      to: [5.75, 1, 0.25],
      length: 30,
      ground: flat((x, y) => y < 1 || (x === 5 && y < 20)),
    });
    expect(Math.max(...at.map(([, y]) => y))).toBe(1);
  });
});
