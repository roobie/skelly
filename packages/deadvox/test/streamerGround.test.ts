import { Streamer } from '@skelly/engine/internal/game/streamer.ts';
import type { MesherPort } from '@skelly/engine/mesh';
import { CHUNK, makeScale, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { fixtureTerrain } from './fixtures/terrain.ts';

const COLUMNS_PER_FRAME = 2;
/** More frames than any stretch below needs, so a streamer that never readies a column fails instead of looping. */
const FRAME_LIMIT = 2000;
const SCALE = { ...makeScale(0.5), minCy: 0, maxCy: 0 };

/** Meshing plays no part in what is published or readied, so its requests go unanswered. */
const silentWorker: MesherPort = { listen: () => undefined, post: () => undefined };

const around = (cx: number, cz: number): string[] =>
  [-1, 0, 1].flatMap((dz) => [-1, 0, 1].map((dx) => `${cx + dx},${cz + dz}`));

it('readies a column’s ground once its surroundings are published and resident, again when they change, within the frame’s column budget', () => {
  const streamer = new Streamer({
    world: new World(),
    meshes: {
      keys: () => [].values(),
      set: () => undefined,
      remove: () => undefined,
      setRevealedColumns: () => undefined,
    },
    mesher: { count: 1, create: () => silentWorker },
    terrain: fixtureTerrain({ scale: SCALE, floor: 4 }),
    colors: new Uint8Array(256 * 3).fill(255),
    patterns: new Uint8Array(256),
    weatherable: new Uint8Array(256),
    scale: SCALE,
    radius: 3,
    preloadRings: 0,
    columnsPerFrame: COLUMNS_PER_FRAME,
    hysteresis: 1.5,
  });
  const published = new Set<string>();
  /** Columns readied since anything around them last changed. */
  const ready = new Set<string>();
  let spent = 0;
  const changed = (cx: number, cz: number) => {
    for (const column of around(cx, cz)) {
      ready.delete(column);
    }
  };
  streamer.onColumn = (cx, cz) => {
    published.add(`${cx},${cz}`);
    changed(cx, cz);
    spent += 1;
  };
  streamer.onColumnUnload = (cx, cz) => {
    published.delete(`${cx},${cz}`);
    changed(cx, cz);
  };
  streamer.warmColumn = (cx, cz) => {
    for (const column of around(cx, cz)) {
      expect(published).toContain(column);
      const [x, z] = column.split(',').map(Number) as [number, number];
      expect(streamer.hasGeneratedColumn(x, z)).toBe(true);
    }
    ready.add(`${cx},${cz}`);
    spent += 1;
    return 1;
  };
  const surrounded = () =>
    [...published].filter((column) => {
      const [cx, cz] = column.split(',').map(Number) as [number, number];
      return around(cx, cz).every((near) => published.has(near));
    });
  /**
   * Streams around a column until a frame publishes nothing, so all of it is published, and every published column
   * with published surroundings has its ground readied.
   */
  const stream = (cx: number, cz: number) => {
    let frames = 0;
    do {
      spent = 0;
      streamer.update((cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK);
      expect(spent).toBeLessThanOrEqual(COLUMNS_PER_FRAME);
      frames += 1;
    } while (frames < FRAME_LIMIT && !(spent === 0 && surrounded().every((column) => ready.has(column))));
    expect(frames).toBeLessThan(FRAME_LIMIT);
    expect(surrounded()).not.toHaveLength(0);
  };
  stream(0, 0);
  // Far enough that the first columns unload, then one step, so columns at the old edge gain and lose neighbours.
  stream(12, 0);
  stream(13, 1);
});
