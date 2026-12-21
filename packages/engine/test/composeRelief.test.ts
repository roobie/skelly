import { describe, expect, it } from 'vitest';
import { LOT_REACH_M, profileHeight } from '../src/core/authoredTerrain.mjs';
import { composeRelief, overlookStand, type Relief, reliefIssues } from '../src/core/composeRelief.ts';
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
const calm = { x0: 230, z0: 230, x1: 270, z1: 270 };
const draw = (seed: number) =>
  composeRelief(relief, {
    seed,
    id: 'fixture',
    bounds,
    ground,
    calm: [calm],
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

  it.each(SEEDS)('leaves the calm edge band and the calm ground at the base height (seed %s)', (seed) => {
    const layout = { ground, terrain: draw(seed).terrain };
    const inBand = (x: number, z: number) =>
      Math.min(x - bounds.x0, bounds.x1 - x, z - bounds.z0, bounds.z1 - z) < relief.edgeMetres;
    const inCalm = (x: number, z: number) => x >= calm.x0 && x <= calm.x1 && z >= calm.z0 && z <= calm.z1;
    const moved: string[] = [];
    let checked = 0;
    for (let x = bounds.x0; x <= bounds.x1; x += 2) {
      for (let z = bounds.z0; z <= bounds.z1; z += 2) {
        if (inBand(x, z) || inCalm(x, z)) {
          checked += 1;
          if (profileHeight(layout, x, z) !== ground) {
            moved.push(`${x},${z}`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(moved).toEqual([]);
  });

  it.each(SEEDS)('records each row, drawing no more than it asked and exactly what it records (seed %s)', (seed) => {
    const { terrain, water, rows } = draw(seed);
    expect(rows.map(({ row }) => row)).toEqual(['ridges', 'valleys', 'hills', 'ponds']);
    expect(rows.every(({ asked, drawn }) => drawn <= asked)).toBe(true);
    expect(rows.reduce((sum, { drawn }) => sum + drawn, 0)).toBe(terrain.length);
    expect(rows.at(-1)!.drawn).toBe(water.length);
  });
});

describe('relief admission', () => {
  // A square of empty land, 200 m across, and one row at a time whose every draw is the same size: the refused row's
  // short radius alone would fit many times over, so only its long radius, its shore and its margins refuse it.
  const square = { x0: 0, z0: 0, x1: 200, z1: 200 };
  const Radius = 30;
  const Shore = 2;
  const only = (row: Partial<Pick<ReliefDef, 'forms' | 'water'>>): ReliefDef => ({
    maxGrade: 0.4,
    edgeMetres: 0,
    aroundFixedMetres: 0,
    attempts: 64,
    forms: [],
    water: [],
    ...row,
  });
  const hill = (aspect: number): ReliefDef =>
    only({
      forms: [
        {
          kind: 'hill',
          id: 'hill',
          count: [1, 1],
          radiusMetres: [Radius, Radius],
          aspect: [aspect, aspect],
          riseMetres: [1, 1],
        },
      ],
    });
  const pond = (aspect: number): ReliefDef =>
    only({
      water: [
        {
          id: 'pond',
          count: [1, 1],
          radiusMetres: [Radius, Radius],
          aspect: [aspect, aspect],
          depthMetres: [3, 3],
          leastDepthMetres: 0.5,
          freeboardMetres: 0.25,
          shoreMetres: Shore,
        },
      ],
    });
  const drawnOn = (def: ReliefDef) =>
    composeRelief(def, {
      seed: 1,
      id: 'admission',
      bounds: square,
      ground,
      calm: [],
      noiseMetres: 0,
      blockMetres: 0.5,
    });

  // Half the square's span, past which no claim may reach from its centre.
  const half = (square.x1 - square.x0) / 2;

  it('refuses an elongated hill whose long radius never fits, and draws one that just does', () => {
    // A hill reaches its radii, so its long radius fits within half the span.
    const limit = half / Radius;
    expect(reliefIssues(hill(limit * 1.02), square, 0.5).map(([path]) => path)).toEqual(['.relief.forms[0]']);
    expect(reliefIssues(hill(limit * 0.98), square, 0.5)).toEqual([]);
    expect(drawnOn(hill(limit * 0.98)).rows).toEqual([{ row: 'hill', asked: 1, drawn: 1 }]);
  });

  it('refuses an elongated body of water whose shore and margins never fit, and draws one that just does', () => {
    // How far a body's outline stands past its rim, read from a round body the drawing places.
    const [round] = drawnOn(pond(1)).water;
    expect(round).toBeDefined();
    const xs = round!.water.polygon.map(([x]) => x);
    const spread = (Math.max(...xs) - Math.min(...xs)) / (2 * Radius);
    const margins = Shore + LOT_REACH_M;
    const limit = (half - margins) / (Radius * spread);
    // Dropping the outline's spread, or the shore and the lot's reach, admits a longer body; the refused aspect lies
    // between the true limit and the nearer of those, so either mistake fails this case.
    const looser = Math.min((half - margins) / Radius, half / (Radius * spread));
    expect(spread).toBeGreaterThan(1);
    expect(margins).toBeGreaterThan(0);
    const refused = (limit + looser) / 2;
    expect(reliefIssues(pond(refused), square, 0.5).map(([path]) => path)).toEqual(['.relief.water[0]']);
    expect(reliefIssues(pond(limit * 0.98), square, 0.5)).toEqual([]);
    expect(drawnOn(pond(limit * 0.98)).rows).toEqual([{ row: 'pond', asked: 1, drawn: 1 }]);
  });
});

describe('an overlook', () => {
  // One hill whose top is reserved, and a pond in the low ground off it: no crest is open, so the stand falls back.
  const hill = {
    kind: 'hill' as const,
    centre: [100, 100] as [number, number],
    radii: [60, 60] as [number, number],
    rise: 10,
  };
  const pond: Relief['water'][number] = {
    row: 'ponds',
    water: {
      level: ground,
      shore: 2,
      polygon: [
        [200, 180],
        [220, 180],
        [220, 200],
        [200, 200],
      ],
    },
    reserved: { x0: 195, z0: 175, x1: 225, z1: 205 },
  };
  const land = { x0: 0, z0: 0, x1: 260, z1: 260 };
  const profile = (x: number, z: number) => profileHeight({ ground, terrain: [hill] }, x, z);
  const top = { x0: 90, z0: 90, x1: 110, z1: 110 };

  it('stands on the highest open ground when every crest is reserved, facing the water', () => {
    const stand = overlookStand({ terrain: [hill], water: [pond], rows: [] }, [top, pond.reserved], { land, profile });
    expect(stand).toBeDefined();
    const [x, z] = stand!.at;
    expect(x >= top.x0 && x < top.x1 && z >= top.z0 && z < top.z1).toBe(false);
    // Every open point of a coarse grid over the land stands no higher.
    for (let gx = land.x0; gx <= land.x1; gx += 20) {
      for (let gz = land.z0; gz <= land.z1; gz += 20) {
        const open = !(gx >= top.x0 && gx < top.x1 && gz >= top.z0 && gz < top.z1);
        if (open) {
          expect(profile(gx, gz)).toBeLessThanOrEqual(profile(x, z));
        }
      }
    }
    // A bearing is clockwise from north, towards negative z; the pond lies south-east of the hill.
    expect(stand!.bearing).toBeGreaterThan(90);
    expect(stand!.bearing).toBeLessThan(180);
  });

  it('stands only on the crest kind it names, the ridge line rather than the nearer hilltop or the other way round', () => {
    const [Far, Near] = [20, 190];
    const ridgeAt = (z: number) => ({
      kind: 'ridge' as const,
      points: [
        [150, z],
        [200, z],
      ] as [number, number][],
      width: 40,
      rise: 8,
    });
    const standing = (z: number, only?: 'ridge' | 'hill') => {
      const terrain = [hill, ridgeAt(z)];
      return overlookStand({ terrain, water: [pond], rows: [] }, [], {
        land,
        profile: (px, pz) => profileHeight({ ground, terrain }, px, pz),
        only,
      })!.at;
    };
    const lineAt = (z: number) => ({ z, x: expect.toSatisfy((x: number) => x >= 150 && x <= 200) });
    const [far, near] = [lineAt(Far), lineAt(Near)];
    // The ridge lies far from the water and the hilltop near it, and then the other way about.
    expect(standing(Far)).toEqual(hill.centre);
    expect(standing(Far, 'ridge')).toEqual([far.x, far.z]);
    expect(standing(Near)).toEqual([near.x, near.z]);
    expect(standing(Near, 'hill')).toEqual(hill.centre);
  });
});
