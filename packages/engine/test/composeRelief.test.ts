import { describe, expect, it } from 'vitest';
import { profileHeight } from '../src/core/authoredTerrain.mjs';
import { composeRelief } from '../src/core/composeRelief.ts';
import type { ReliefDef } from '../src/core/schema/scenarios.ts';

// A relief crowded enough that its rows overlap often and each row's steepest draw, added to the others', breaks the
// grade: the drawing must refuse or leave out forms to keep it.
const relief: ReliefDef = {
  maxGrade: 0.4,
  edgeMetres: 30,
  aroundFixedMetres: 20,
  attempts: 32,
  forms: [
    {
      kind: 'ridge',
      id: 'ridges',
      count: [3, 3],
      lengthMetres: [200, 300],
      widthMetres: [50, 60],
      bendMetres: 40,
      riseMetres: [10, 13],
    },
    {
      kind: 'valley',
      id: 'valleys',
      count: [3, 3],
      lengthMetres: [200, 300],
      widthMetres: [50, 60],
      bendMetres: 40,
      depthMetres: [5, 7],
    },
    { kind: 'hill', id: 'hills', count: [8, 8], radiusMetres: [40, 60], aspect: [1, 1.4], riseMetres: [5, 9] },
  ],
  water: [
    {
      id: 'ponds',
      count: [3, 3],
      radiusMetres: [24, 30],
      aspect: [1, 1.3],
      depthMetres: [4, 5],
      leastDepthMetres: 0.5,
      freeboardMetres: 0.25,
      shoreMetres: 2,
    },
  ],
};
const bounds = { x0: 0, z0: 0, x1: 500, z1: 500 };
const ground = 20;
const SEEDS = [1, 2, 3];
const draw = (seed: number) =>
  composeRelief(relief, {
    seed,
    id: 'fixture',
    bounds,
    ground,
    calm: [{ x0: 230, z0: 230, x1: 270, z1: 270 }],
    noiseMetres: 0.5,
    blockMetres: 0.5,
  });

describe('a drawn relief', () => {
  it('asks for more steepness than its grade allows, so the grade rule has to bite', () => {
    const steepest = (amount: number, across: number) => (1.5 * amount) / across;
    const [ridge, valley, hill] = relief.forms;
    const rise = Math.max(
      ridge?.kind === 'ridge' ? steepest(ridge.riseMetres[1], ridge.widthMetres[0]) : 0,
      hill?.kind === 'hill' ? steepest(hill.riseMetres[1], hill.radiusMetres[0]) : 0,
    );
    const channel = valley?.kind === 'valley' ? steepest(valley.depthMetres[1], valley.widthMetres[0]) : 0;
    const hollow = steepest(relief.water[0]!.depthMetres[1], relief.water[0]!.radiusMetres[0]);
    expect(rise + channel + hollow).toBeGreaterThan(relief.maxGrade);
  });

  it.each(SEEDS)('keeps every slope of the land within the grade (seed %s)', (seed) => {
    const { terrain } = draw(seed);
    const layout = { ground, terrain };
    const step = 0.25;
    const steep: string[] = [];
    for (let x = bounds.x0; x <= bounds.x1; x += 2) {
      for (let z = bounds.z0; z <= bounds.z1; z += 2) {
        const dx = (profileHeight(layout, x + step, z) - profileHeight(layout, x - step, z)) / (2 * step);
        const dz = (profileHeight(layout, x, z + step) - profileHeight(layout, x, z - step)) / (2 * step);
        const grade = Math.hypot(dx, dz);
        if (grade > relief.maxGrade + 1e-3) {
          steep.push(`${x},${z} at ${grade.toFixed(3)}`);
        }
      }
    }
    expect(terrain.length).toBeGreaterThan(1);
    expect(steep).toEqual([]);
  });

  it.each(SEEDS)('sets each body of water below its lowest rim and above its bed (seed %s)', (seed) => {
    const { terrain, water } = draw(seed);
    const layout = { ground, terrain };
    expect(water.length).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const [index, { water: body }] of water.entries()) {
      let rim = Number.POSITIVE_INFINITY;
      body.polygon.forEach((a, i) => {
        const b = body.polygon[(i + 1) % body.polygon.length]!;
        for (let t = 0; t < 1; t += 0.01) {
          rim = Math.min(rim, profileHeight(layout, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t));
        }
      });
      const xs = body.polygon.map(([x]) => x);
      const zs = body.polygon.map(([, z]) => z);
      const bed = profileHeight(
        layout,
        (Math.min(...xs) + Math.max(...xs)) / 2,
        (Math.min(...zs) + Math.max(...zs)) / 2,
      );
      if (!(bed < body.level && body.level < rim)) {
        wrong.push(`water[${index}]: bed ${bed}, level ${body.level}, rim ${rim}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each(SEEDS)('records each row, drawing no more than it asked and exactly what it records (seed %s)', (seed) => {
    const { terrain, water, rows } = draw(seed);
    expect(rows.map(({ row }) => row)).toEqual(['ridges', 'valleys', 'hills', 'ponds']);
    expect(rows.every(({ asked, drawn }) => drawn <= asked)).toBe(true);
    expect(rows.reduce((sum, { drawn }) => sum + drawn, 0)).toBe(terrain.length);
    expect(rows.at(-1)!.drawn).toBe(water.length);
  });
});
