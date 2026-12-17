import { BLOCK_SIZE } from '@skelly/engine/world';
import { afterEach, expect, it, vi } from 'vitest';
import { coverLines, coverSwatches, type MapCover } from '../src/siteMapCover.ts';
import { renderCover } from '../src/siteMapRender.ts';

const width = 97;
const height = 91;
const frame = {
  width,
  height,
  bounds: { minX: -3, minZ: -3, maxX: width * BLOCK_SIZE - 3, maxZ: height * BLOCK_SIZE - 3 },
};
const bounds = { x0: 0, x1: 40.5, z0: 0, z1: 37.5 };
const profile = (x: number) => (x < BLOCK_SIZE ? 'sliver' : 'field');
const cover: MapCover = {
  bounds,
  profiles: ['field', 'sliver'],
  classAt: profile,
  inspectAt: (x) => ({ source: 'region', profile: profile(x), index: 0, distance: x, noise: 0 }),
};

const raster = () => {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const ctx = {
    createImageData: () => ({ data: new Uint8ClampedArray(pixels.length) }),
    putImageData: (image: ImageData, ...args: number[]) => {
      const [, , , top = 0, , rows = height] = args;
      const start = top * width * 4;
      pixels.set(image.data.subarray(start, (top + rows) * width * 4), start);
    },
  };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  vi.stubGlobal('requestAnimationFrame', queueMicrotask);
  return pixels;
};

afterEach(() => vi.unstubAllGlobals());

it('publishes separated marks across the layout before replacing them with exact block-centre classes', async () => {
  const pixels = raster();
  let first: Uint8ClampedArray | undefined;
  let initialProgress: number | undefined;
  let hover: string[] | undefined;
  await renderCover(frame, cover, new AbortController().signal, (_, progress) => {
    if (!first) {
      first = pixels.slice();
      initialProgress = progress;
      hover = coverLines(cover, BLOCK_SIZE / 2, BLOCK_SIZE / 2);
    }
  });
  const colours = new Map(coverSwatches(cover).map(({ profile: id, rgb }) => [id, rgb]));
  const cells = Array.from({ length: width * height }, (_, index) => {
    const col = index % width;
    const row = Math.floor(index / width);
    const x = frame.bounds.minX + (col + 0.5) * BLOCK_SIZE;
    const z = frame.bounds.minZ + (row + 0.5) * BLOCK_SIZE;
    const offset = index * 4;
    const inside = x >= bounds.x0 && x < bounds.x1 && z >= bounds.z0 && z < bounds.z1;
    const quadrant = Number(col >= width / 2) + 2 * Number(row >= height / 2);
    const marked = first![offset + 3]! > 0;
    const filled = pixels[offset + 3]! > 0;
    const winner = profile(x);
    const matches = colours.get(winner)!.every((value, i) => value === pixels[offset + i]);
    return { inside, quadrant, marked, filled, winner, matches };
  });
  const layout = cells.filter(({ inside }) => inside);
  const quadrants = (painted: boolean) =>
    new Set(layout.filter(({ marked }) => marked === painted).map(({ quadrant }) => quadrant));
  expect(quadrants(true).size).toBe(4);
  expect(quadrants(false)).toEqual(quadrants(true));
  expect(initialProgress).toBe(0);
  expect(cells.some(({ inside, marked, filled }) => !inside && (marked || filled))).toBe(false);
  const narrow = layout.filter(({ winner }) => winner === 'sliver');
  expect(narrow.length).toBeGreaterThan(0);
  expect(narrow.some(({ marked }) => marked)).toBe(false);
  expect(hover?.[0]).toContain('sliver');
  expect(hover!.length).toBeGreaterThan(1);
  expect(layout.every(({ filled, matches }) => filled && matches)).toBe(true);
});

it('stops sampling and publishing when the first overview is cancelled', async () => {
  raster();
  const controller = new AbortController();
  const reason = new Error('Replaced');
  const classAt = vi.fn(profile);
  let samples = 0;
  const publish = vi.fn(() => {
    samples = classAt.mock.calls.length;
    controller.abort(reason);
  });
  await expect(renderCover(frame, { ...cover, classAt }, controller.signal, publish)).rejects.toBe(reason);
  expect(publish).toHaveBeenCalledOnce();
  expect(samples).toBeGreaterThan(0);
  expect(classAt).toHaveBeenCalledTimes(samples);
});
