import type { MesherHandlers } from '@skelly/engine/internal/game/mesherProtocol.ts';
import { Streamer, type ViewMeshing } from '@skelly/engine/internal/game/streamer.ts';
import type { ViewOrder } from '@skelly/engine/internal/game/viewOrder.ts';
import type { ViewShape } from '@skelly/engine/internal/game/viewShape.ts';
import type { MesherPort, ToMesher } from '@skelly/engine/mesh';
import { CHUNK, makeScale, World } from '@skelly/engine/world';
import { afterEach, expect, it } from 'vitest';
import { fixtureTerrain } from './fixtures/terrain.ts';

/** Answers every mesh request with a non-empty mesh when `drain` runs. */
class AnsweringWorker implements MesherPort {
  static instances: AnsweringWorker[] = [];
  /** Every requested mesh's key, in request order. */
  static requested: string[] = [];
  private handlers: MesherHandlers | undefined;
  private readonly waiting: Extract<ToMesher, { type: 'mesh' }>[] = [];
  constructor() {
    AnsweringWorker.instances.push(this);
  }
  listen(handlers: MesherHandlers): void {
    this.handlers = handlers;
  }
  post(message: ToMesher): void {
    if (message.type === 'mesh') {
      AnsweringWorker.requested.push(message.key);
      this.waiting.push(message);
    }
  }
  drain(): void {
    for (const { key, version } of this.waiting.splice(0)) {
      const mesh = { indices: new Uint32Array(3) };
      this.handlers?.message({ type: 'mesh', key, version, ms: 0, mesh } as never);
    }
  }
}

afterEach(() => {
  AnsweringWorker.instances = [];
  AnsweringWorker.requested = [];
});

const RADIUS = 4;
const HYSTERESIS = 1.5;
const distance = (key: string, [pcx, pcz]: readonly [number, number]) => {
  const [cx, , cz] = key.split(',').map(Number) as [number, number, number];
  return Math.hypot(cx - pcx, cz - pcz);
};

const liveStreamer = (preloadRings = 0) => {
  const drawn = new Map<string, unknown>();
  const reveal = { columns: new Set<string>() };
  const meshes = {
    keys: () => drawn.keys(),
    set: (key: string, _at: unknown, mesh: unknown) => drawn.set(key, mesh),
    remove: (key: string) => drawn.delete(key),
    setRevealedColumns: (columns: Set<string>) => {
      reveal.columns = columns;
    },
  };
  const streamer = new Streamer({
    world: new World(),
    meshes: meshes as never,
    mesher: { count: 1, create: () => new AnsweringWorker() },
    terrain: fixtureTerrain({ scale: { ...makeScale(0.5), minCy: 0, maxCy: 0 }, floor: 4 }),
    colors: new Uint8Array(256 * 3).fill(255),
    patterns: new Uint8Array(256),
    weatherable: new Uint8Array(256),
    scale: { ...makeScale(0.5), minCy: 0, maxCy: 0 },
    radius: RADIUS,
    preloadRings,
    columnsPerFrame: 2,
    hysteresis: HYSTERESIS,
  });
  /** Streams around column (cx, cz) until nothing more loads. */
  const settle = (cx: number, cz: number, view?: readonly [number, number], meshing?: ViewMeshing) => {
    for (let frame = 0; frame < 400; frame++) {
      streamer.update(
        (cx + 0.5) * CHUNK,
        (cz + 0.5) * CHUNK,
        view && [(view[0] + 0.5) * CHUNK, (view[1] + 0.5) * CHUNK],
        meshing,
      );
      for (const worker of AnsweringWorker.instances) {
        worker.drain();
      }
    }
  };
  return { streamer, drawn, reveal, settle };
};

it('requires the body column and every immediate neighbour to be generated before reporting ready', () => {
  const { streamer } = liveStreamer();
  streamer.setReplayControlled();
  streamer.update(0, 0);
  const neighbours: [number, number][] = [];
  for (let z = -1; z <= 1; z++) {
    for (let x = -1; x <= 1; x++) {
      neighbours.push([x, z]);
      expect(streamer.publishReplayColumn(x, z)).toBe(true);
    }
  }
  expect(streamer.isReady(0, 0)).toBe(true);
  for (const [cx, cz] of neighbours) {
    streamer.unloadForReplay(cx, cz);
    expect(streamer.isReady(0, 0)).toBe(false);
    expect(streamer.publishReplayColumn(cx, cz)).toBe(true);
    expect(streamer.isReady(0, 0)).toBe(true);
  }
});

it.each([0, 1, 2])('keeps view-edge terrain revealed while loading %i extra sky rings', (preloadRings) => {
  const { streamer, drawn, reveal, settle } = liveStreamer(preloadRings);
  settle(0, 0);
  expect(streamer.unmeshedColumns(0.5 * CHUNK, 0.5 * CHUNK, RADIUS)).toBe(0);
  const outside = [...drawn.keys()].filter((key) => distance(key, [0, 0]) > RADIUS);
  expect(outside).toEqual([]);
  // Drawn columns are those inside the disc, which the hole count above found complete.
  const generated = streamer.generatedColumns().map(([cx, cz]) => `${cx},0,${cz}`);
  const inside = generated.filter((key) => distance(key, [0, 0]) <= RADIUS);
  expect(new Set(drawn.keys())).toEqual(new Set(inside));
  expect(inside.length).toBeGreaterThan(0);
  for (const key of inside) {
    const [cx, , cz] = key.split(',');
    expect(reveal.columns.has(`${cx},${cz}`)).toBe(true);
  }
  const loadedRadius = RADIUS + preloadRings;
  expect(generated.filter((key) => distance(key, [0, 0]) > loadedRadius + Math.SQRT2)).toEqual([]);
  const loaded = new Set(generated);
  for (let z = -loadedRadius; z <= loadedRadius; z++) {
    for (let x = -loadedRadius; x <= loadedRadius; x++) {
      if (Math.hypot(x, z) <= loadedRadius) {
        expect(loaded.has(`${x},0,${z}`)).toBe(true);
      }
    }
  }
  const ahead = generated.filter((key) => distance(key, [0, 0]) > RADIUS + Math.SQRT2);
  if (preloadRings > 0) {
    expect(ahead.length).toBeGreaterThan(0);
  }
  for (const key of ahead) {
    const [cx, , cz] = key.split(',');
    expect(reveal.columns.has(`${cx},${cz}`)).toBe(false);
  }
});

it.each([0, 1, 2])('keeps the sky margin resident across a border step with %i extra rings', (preloadRings) => {
  const { streamer, drawn, settle } = liveStreamer(preloadRings);
  settle(0, 0);
  settle(1, 0);
  const loaded = new Set(streamer.generatedColumns().map(([cx, cz]) => `${cx},${cz}`));
  const shown = new Set(drawn.keys());
  const arrived: string[] = [];
  streamer.onColumn = (cx, cz) => arrived.push(`${cx},${cz}`);
  settle(0, 0);
  settle(1, 0);
  expect(arrived).toEqual([]);
  expect(new Set(streamer.generatedColumns().map(([cx, cz]) => `${cx},${cz}`))).toEqual(loaded);
  expect(new Set(drawn.keys())).toEqual(shown);
});

it('streams the new columns when the player crosses a column border after an idle stretch', () => {
  const { streamer, drawn, settle } = liveStreamer();
  settle(0, 0);
  const arrived: string[] = [];
  streamer.onColumn = (cx, cz) => arrived.push(`${cx},${cz}`);
  settle(0, 0);
  expect(arrived).toEqual([]);
  settle(5, 0);
  expect(arrived.length).toBeGreaterThan(0);
  expect(streamer.unmeshedColumns(5.5 * CHUNK, 0.5 * CHUNK, RADIUS)).toBe(0);
  expect(drawn.has('5,0,0')).toBe(true);
});

it('meshes around a detached view while the avatar column stays resident and published', () => {
  const { streamer, settle } = liveStreamer();
  const published: string[] = [];
  const unloaded: string[] = [];
  streamer.onColumn = (cx, cz) => published.push(`${cx},${cz}`);
  streamer.onColumnUnload = (cx, cz) => unloaded.push(`${cx},${cz}`);
  const view: [number, number] = [3 * RADIUS, 0];
  settle(0, 0, view);
  expect(streamer.unmeshedColumns((view[0] + 0.5) * CHUNK, 0.5 * CHUNK, RADIUS)).toBe(0);
  // Moving the view on makes the unload pass run while the avatar's columns are published.
  streamer.update(0.5 * CHUNK, 0.5 * CHUNK, [(-3 * RADIUS + 0.5) * CHUNK, 0.5 * CHUNK]);
  expect(streamer.hasGeneratedColumn(0, 0)).toBe(true);
  settle(0, 0, [-3 * RADIUS, 0]);
  expect(streamer.hasGeneratedColumn(0, 0)).toBe(true);
  expect(published).toContain('0,0');
  expect(unloaded).not.toContain('0,0');
  // The published ring is the meshed disc grown by one column, so it reaches a diagonal step past the radius.
  expect(
    published.every((key) => Math.hypot(...(key.split(',').map(Number) as [number, number])) <= RADIUS + Math.SQRT2),
  ).toBe(true);
});

it('meshes the whole disc first in the order a view hands over, and re-meshes nothing for a new order', () => {
  const { streamer, drawn, settle } = liveStreamer();
  const eastFirst: ViewOrder = { rank: (dx) => -dx };
  settle(0, 0, [0, 0], { order: eastFirst });
  const [firstColumn] = AnsweringWorker.requested[0]!.split(',').map(Number);
  expect(firstColumn).toBeGreaterThan(0);
  expect(streamer.unmeshedColumns(0.5 * CHUNK, 0.5 * CHUNK, RADIUS)).toBe(0);
  const disc = new Set(drawn.keys());
  expect([...disc].every((key) => distance(key, [0, 0]) <= RADIUS)).toBe(true);
  const requested = AnsweringWorker.requested.length;
  settle(0, 0, [0, 0], { order: { rank: (dx) => dx } });
  expect(AnsweringWorker.requested.length).toBe(requested);
  expect(new Set(drawn.keys())).toEqual(disc);
});

it('meshes only a shaped view, keeps the avatar disc published, and reshapes back to the disc', () => {
  const { streamer, drawn, settle } = liveStreamer();
  const published = new Set<string>();
  streamer.onColumn = (cx, cz) => published.add(`${cx},${cz}`);
  const east: ViewShape = {
    includes: (dx, dz, slack) => dx >= -slack && Math.hypot(dx, dz) <= 2 * RADIUS + slack,
    extent: 2 * RADIUS,
  };
  settle(0, 0, [0, 0], { shape: east });
  const drawnColumns = () => [...drawn.keys()].map((key) => key.split(',').map(Number) as [number, number, number]);
  expect(drawnColumns().every(([cx]) => cx >= 0)).toBe(true);
  expect(drawn.has(`${2 * RADIUS},0,0`)).toBe(true);
  expect(published.has(`${-RADIUS},0`)).toBe(true);
  settle(0, 0);
  expect(drawn.has(`${-RADIUS},0,0`)).toBe(true);
  expect(drawnColumns().every(([cx, , cz]) => Math.hypot(cx, cz) <= RADIUS + HYSTERESIS)).toBe(true);
});
