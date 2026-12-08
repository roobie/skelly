// Holdout's large sites as a seed composes them: each compound takes one whole fill cell, is shut with its gates
// closed, and has every building reachable through each gate alone. Why a large site is a compound:
// `docs/holdout.md`, "Large sites".
import { buildingFootprint, placementOf } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import type { CompoundAskDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import { turned } from '@skelly/engine/internal/core/templates.ts';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

/** Blocks per metre. */
const PER_METRE = 2;
/** The courses a standing body fills above the ground course; anything solid in them stops a walker. */
const BODY_COURSES = 4;
/** Seeds tried for a turn of each parity, so each plan is walked both as authored and turned a quarter. */
const SEARCH = 32;

const { registry } = startupContent();
const scenario = (() => {
  const found = registry.scenarios.get('holdout');
  if (found?.kind !== 'composedSite') {
    throw new Error('Holdout is a composed site');
  }
  return found;
})();
const compounds = scenario.asks.filter((ask): ask is CompoundAskDef => ask.kind === 'compound');

const layouts = new Map<number, ReturnType<typeof composeLayout>>();
/** The seed's whole land, composed once for every compound walked in it. */
const composedLand = (seed: number) => {
  if (!layouts.has(seed)) {
    layouts.set(seed, composeLayout(seed, registry, scenario));
  }
  return layouts.get(seed)!;
};

/** One compound as the seed placed it: its record and its children's layout buildings. */
const composed = (ask: CompoundAskDef, seed: number) => {
  const { layout, composition } = composedLand(seed);
  const record = composition.compounds.find((compound) => compound.ask === ask.id);
  if (!record) {
    throw new Error(`seed ${seed} placed no ${ask.id}`);
  }
  const children = layout.buildings.flatMap((building, index) => {
    const origin = composition.buildings[index];
    return origin?.role === 'compound' && origin.ask === ask.id ? [{ building, origin }] : [];
  });
  return { composition, record, children };
};

type Parity = 'as authored or a half turn' | 'a quarter turn off';
const PARITIES: readonly Parity[] = ['as authored or a half turn', 'a quarter turn off'];

/** The compound of the first seed whose plan stands in a turn of the given parity, found when a case first asks. */
const turnedBy = (ask: CompoundAskDef, parity: Parity) => {
  for (let seed = 1; seed <= SEARCH; seed++) {
    const world = composed(ask, seed);
    if (world.record.turn % 2 === PARITIES.indexOf(parity)) {
      return world;
    }
  }
  throw new Error(`no seed up to ${SEARCH} stands ${ask.id} ${parity}`);
};

type World = ReturnType<typeof composed>;
type Gate = World['record']['gates'][number];

/**
 * The compound's ground as a walker meets it, a block a cell over its rectangle and a margin round it: solid where a
 * child's blocks stand in a body's courses, and across every gate but `open`. Furniture is air, doors and parked
 * hulks alike, so the walk tests the shells and the barriers, not the clutter inside them.
 */
const walkGrid = (world: World, open: Gate | 'none') => {
  const { record, children } = world;
  const margin = 2;
  const x0 = record.rect.x0 * PER_METRE - margin;
  const z0 = record.rect.z0 * PER_METRE - margin;
  const width = (record.rect.x1 - record.rect.x0) * PER_METRE + 2 * margin;
  const depth = (record.rect.z1 - record.rect.z0) * PER_METRE + 2 * margin;
  const solid = new Uint8Array(width * depth);
  const mark = (x: number, z: number) => {
    if (x >= x0 && x < x0 + width && z >= z0 && z < z0 + depth) {
      solid[x - x0 + width * (z - z0)] = 1;
    }
  };
  const groundCourse = scenario.ground * PER_METRE;
  for (const { building } of children) {
    const { template, origin, turn } = placementOf(registry, building);
    const [sx, sy, sz] = template.size;
    for (let y = 0; y < sy; y++) {
      const course = origin[1] + y - groundCourse;
      if (course < 1 || course > BODY_COURSES) {
        continue;
      }
      for (let z = 0; z < sz; z++) {
        for (let x = 0; x < sx; x++) {
          if (template.blocks[x + sx * (z + sz * y)] !== 0) {
            const [u, v] = turned(template.size, turn, x, z);
            mark(origin[0] + u, origin[2] + v);
          }
        }
      }
    }
  }
  for (const gate of record.gates) {
    if (open === gate) {
      continue;
    }
    // A bar across the gate's mouth, the line of cells just inside the plan's edge on its side.
    const { at, side, widthMetres } = gate;
    const across = side === 'n' || side === 's';
    const along = (across ? at[0] : at[1]) * PER_METRE;
    const half = (widthMetres * PER_METRE) / 2;
    const edge = { n: record.rect.z0, s: record.rect.z1, w: record.rect.x0, e: record.rect.x1 }[side];
    const line = edge * PER_METRE - (side === 's' || side === 'e' ? 1 : 0);
    for (let cell = along - half; cell < along + half; cell++) {
      if (across) {
        mark(cell, line);
      } else {
        mark(line, cell);
      }
    }
  }
  /** Every free cell reached from `start` stepping along x and z. */
  const reach = ([sx, sz]: [number, number]): ((x: number, z: number) => boolean) => {
    const seen = new Uint8Array(width * depth);
    const queue = [[sx - x0, sz - z0] as const];
    seen[sx - x0 + width * (sz - z0)] = 1;
    while (queue.length > 0) {
      const [x, z] = queue.pop()!;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = x + dx;
        const nz = z + dz;
        const index = nx + width * nz;
        if (nx >= 0 && nz >= 0 && nx < width && nz < depth && !seen[index] && !solid[index]) {
          seen[index] = 1;
          queue.push([nx, nz]);
        }
      }
    }
    return (x, z) => seen[x - x0 + width * (z - z0)] === 1;
  };
  return { reach, outside: [x0, z0] as [number, number] };
};

it('Holdout asks for its large sites as compounds', () => {
  expect(compounds.length, 'the case table below walks every compound Holdout asks for').toBeGreaterThan(0);
});

describe.each(compounds.flatMap((ask) => PARITIES.map((parity) => [ask.id, parity, ask] as const)))(
  'Holdout compound %s, %s',
  (_, parity, ask) => {
    it('takes one whole fill cell, its children inside its rectangle, and the fill builds nothing else there', () => {
      const { composition, record, children } = turnedBy(ask, parity);
      const { cellMetres } = ask;
      const column = Math.floor((record.rect.x0 - scenario.bounds.x0) / cellMetres);
      const row = Math.floor((record.rect.z0 - scenario.bounds.z0) / cellMetres);
      const cellX0 = scenario.bounds.x0 + column * cellMetres;
      const cellZ0 = scenario.bounds.z0 + row * cellMetres;
      expect(record.rect.x1, 'the compound ends inside its cell along x').toBeLessThanOrEqual(cellX0 + cellMetres);
      expect(record.rect.z1, 'the compound ends inside its cell along z').toBeLessThanOrEqual(cellZ0 + cellMetres);
      expect(children.map(({ origin }) => origin.child).sort()).toEqual(ask.children.map(({ id }) => id).sort());
      for (const { building, origin } of children) {
        const { x0, z0, x1, z1 } = buildingFootprint(registry, building);
        const inside = x0 >= record.rect.x0 && z0 >= record.rect.z0 && x1 <= record.rect.x1 && z1 <= record.rect.z1;
        expect(inside, `${origin.child} stands inside the compound`).toBe(true);
      }
      const cells = composition.fills.flatMap(({ cells: filled }) => filled);
      expect(cells.find((cell) => cell.column === column && cell.row === row)?.outcome).toBe('held');
    });

    it('has more than one way in, and with every gate shut a walker outside reaches no cell of its plan', () => {
      const world = turnedBy(ask, parity);
      const { record } = world;
      expect(record.gates.length, 'the compound has more than one way in').toBeGreaterThan(1);
      const shut = walkGrid(world, 'none');
      const reached = shut.reach(shut.outside);
      const { x0, z0, x1, z1 } = record.rect;
      const breaches: string[] = [];
      for (let z = z0 * PER_METRE; z < z1 * PER_METRE; z++) {
        for (let x = x0 * PER_METRE; x < x1 * PER_METRE; x++) {
          if (reached(x, z)) {
            breaches.push(`${x / PER_METRE},${z / PER_METRE}`);
          }
        }
      }
      expect(breaches.slice(0, 8), 'cells of the plan a walker reaches with every gate shut').toEqual([]);
    });

    it('lets a walker through each gate alone to every building entrance', () => {
      const world = turnedBy(ask, parity);
      const { record, children } = world;
      const entrances = children
        .filter(({ origin }) => origin.part === 'building')
        .map(({ building, origin }) => {
          const { template, origin: at, turn } = placementOf(registry, building);
          const entrance = template.access?.entrance;
          expect(entrance, `building ${origin.child} has an entrance`).toBeDefined();
          const [u, v] = turned(template.size, turn, entrance![0], entrance![2]);
          return { child: origin.child, cell: [at[0] + u, at[2] + v] as [number, number] };
        });
      expect(entrances.length, 'the compound has buildings').toBeGreaterThan(1);
      for (const gate of record.gates) {
        const [nx, nz] = ({ n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] } as const)[gate.side];
        // The cell just outside the gate's mouth, with every other gate shut, so no walker comes round through another.
        const reached = walkGrid(world, gate).reach([
          Math.floor(gate.at[0] * PER_METRE + (nx < 0 ? -1 : 0)),
          Math.floor(gate.at[1] * PER_METRE + (nz < 0 ? -1 : 0)),
        ]);
        for (const { child, cell } of entrances) {
          expect(reached(...cell), `${child} from ${gate.child}`).toBe(true);
        }
      }
    });
  },
);
