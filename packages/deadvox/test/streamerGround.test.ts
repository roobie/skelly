import { RampSwitch } from '@skelly/engine/internal/core/rampSwitch.ts';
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

/** What readying a column's ground costs of the frame's budget: more than the whole budget for some columns. */
const costOf = (cx: number, cz: number): number => ((cx + cz) % 2 === 0 ? 1 : COLUMNS_PER_FRAME + 1);

/**
 * A streamer whose every publication and readying is checked as it happens, with what breaks a rule noted in `faults`:
 * each starts with budget left in its frame, and a column is readied only among published, resident columns.
 */
const harness = () => {
  const ramps = new RampSwitch(false);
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
    ramps,
  });
  const published = new Set<string>();
  /** Columns readied since anything around them last changed. */
  const ready = new Set<string>();
  const faults: string[] = [];
  let spent = 0;
  const changed = (cx: number, cz: number) => {
    for (const column of around(cx, cz)) {
      ready.delete(column);
    }
  };
  const spend = (cost: number, what: string) => {
    if (spent >= COLUMNS_PER_FRAME) {
      faults.push(`${what} with ${spent} of the frame's budget spent`);
    }
    spent += cost;
  };
  const resident = (column: string) => {
    const [cx, cz] = column.split(',').map(Number) as [number, number];
    return published.has(column) && streamer.hasGeneratedColumn(cx, cz);
  };
  streamer.onColumn = (cx, cz) => {
    published.add(`${cx},${cz}`);
    changed(cx, cz);
    spend(1, `published ${cx},${cz}`);
  };
  streamer.onColumnUnload = (cx, cz) => {
    published.delete(`${cx},${cz}`);
    changed(cx, cz);
  };
  streamer.warmColumn = (cx, cz) => {
    if (!around(cx, cz).every(resident)) {
      faults.push(`readied ${cx},${cz} before its surroundings`);
    }
    ready.add(`${cx},${cz}`);
    spend(costOf(cx, cz), `readied ${cx},${cz}`);
    return costOf(cx, cz);
  };
  const surrounded = () =>
    [...published].filter((column) => {
      const [cx, cz] = column.split(',').map(Number) as [number, number];
      return around(cx, cz).every((near) => published.has(near));
    });
  /**
   * Streams around a column until a frame spends nothing, so all of it is published, and every published column with
   * published surroundings has its ground readied. Returns how many such columns there are, or 0 if that never comes.
   */
  const stream = (cx: number, cz: number): number => {
    for (let frames = 0; frames < FRAME_LIMIT; frames++) {
      spent = 0;
      streamer.update((cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK);
      if (spent === 0 && surrounded().every((column) => ready.has(column))) {
        return surrounded().length;
      }
    }
    return 0;
  };
  return { ramps, ready, faults, stream };
};

it('readies a column’s ground once its surroundings are published and resident, again when they change, out of the frame’s column budget', () => {
  const { faults, stream } = harness();
  // Far enough that the first columns unload, then one step, so columns at the old edge gain and lose neighbours.
  for (const [cx, cz] of [
    [0, 0],
    [12, 0],
    [13, 1],
  ] as const) {
    expect(stream(cx, cz), `around ${cx}, ${cz}`).toBeGreaterThan(0);
  }
  expect(faults).toEqual([]);
});

it('readies the ground of the columns already streamed in when slopes are turned on', () => {
  const { ramps, ready, stream } = harness();
  const streamed = stream(0, 0);
  ready.clear();
  ramps.set(true);
  expect(stream(0, 0)).toBe(streamed);
  expect(streamed).toBeGreaterThan(0);
});
