// Holdout's military complex as a seed composes it: one whole fill cell, a perimeter shut but for its gates, and every
// building reachable through each gate. Why the complex is a compound: `docs/holdout.md`, "Large sites".
import { buildingFootprint, placementOf } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { turned } from '@skelly/engine/internal/core/templates.ts';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

const COMPLEX = 'military_complex';
/** Blocks per metre. */
const PER_METRE = 2;
/** The courses a standing body fills above the ground course; anything solid in them stops a walker. */
const BODY_COURSES = 4;
/** Seeds tried for a turn of each parity, so the plan is walked both as authored and turned a quarter. */
const SEARCH = 32;

const { registry } = startupContent();
const scenario = (() => {
  const found = registry.scenarios.get('holdout');
  if (found?.kind !== 'composedSite') {
    throw new Error('Holdout is a composed site');
  }
  return found;
})();
const ask = (() => {
  const found = scenario.asks.find((candidate) => candidate.id === COMPLEX);
  if (found?.kind !== 'compound') {
    throw new Error('Holdout asks for the military complex as a compound');
  }
  return found;
})();

const worlds = new Map<number, ReturnType<typeof compose>>();
const compose = (seed: number) => {
  const { layout, composition } = composeLayout(seed, registry, scenario);
  const record = composition.compounds.find((compound) => compound.ask === COMPLEX);
  if (!record) {
    throw new Error(`seed ${seed} placed no military complex`);
  }
  const children = layout.buildings.flatMap((building, index) => {
    const origin = composition.buildings[index];
    return origin?.role === 'compound' && origin.ask === COMPLEX ? [{ building, origin }] : [];
  });
  return { composition, record, children };
};
const composed = (seed: number) => {
  if (!worlds.has(seed)) {
    worlds.set(seed, compose(seed));
  }
  return worlds.get(seed)!;
};

type Parity = 'as authored or a half turn' | 'a quarter turn off';
const PARITIES: readonly Parity[] = ['as authored or a half turn', 'a quarter turn off'];

/** The world of the first seed whose plan stands in a turn of the given parity, found when a case first asks. */
const turnedBy = (parity: Parity) => {
  for (let seed = 1; seed <= SEARCH; seed++) {
    const world = composed(seed);
    if (world.record.turn % 2 === PARITIES.indexOf(parity)) {
      return world;
    }
  }
  throw new Error(`no seed up to ${SEARCH} stands the military complex ${parity}`);
};

type World = ReturnType<typeof compose>;
type Gate = World['record']['gates'][number];

type Mark = (x: number, z: number) => void;

/**
 * Every block of the children that stands in a body's courses over the child's own levelled floor. Furniture is air,
 * doors and parked hulks alike.
 */
const markChildren = ({ children }: World, mark: Mark) => {
  for (const { building } of children) {
    const groundCourse = building.position[1] * PER_METRE;
    const { template, origin, turn } = placementOf(registry, building);
    const [sx, sy, sz] = template.size;
    // The template's layers that stand in a body's courses above the ground course.
    const lowest = Math.max(0, groundCourse + 1 - origin[1]);
    const highest = Math.min(sy - 1, groundCourse + BODY_COURSES - origin[1]);
    for (let y = lowest; y <= highest; y++) {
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
};

/** A bar across a gate's mouth: the line of cells just inside the plan's edge on its side. */
const markGate = ({ record }: World, { at, side, widthMetres }: Gate, mark: Mark) => {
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
};

/** Every open cell of a `width` by `depth` grid reached from `start`, stepping along x and z. */
const flood = (solid: Uint8Array, width: number, depth: number, [sx, sz]: [number, number]): Uint8Array => {
  const seen = new Uint8Array(width * depth);
  const queue = [[sx, sz] as const];
  seen[sx + width * sz] = 1;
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
  return seen;
};

/**
 * The compound's ground as a walker meets it, a block a cell over its rectangle and a margin round it: solid where a
 * child's blocks stand in a body's courses, and across every gate but `open`. Furniture is air, doors and parked
 * hulks alike, so the walk tests the shells and the fence, not the clutter inside them.
 */
const walkGrid = (world: World, open: Gate | 'none') => {
  const { record } = world;
  const margin = 2;
  const x0 = record.rect.x0 * PER_METRE - margin;
  const z0 = record.rect.z0 * PER_METRE - margin;
  const width = (record.rect.x1 - record.rect.x0) * PER_METRE + 2 * margin;
  const depth = (record.rect.z1 - record.rect.z0) * PER_METRE + 2 * margin;
  const solid = new Uint8Array(width * depth);
  const mark: Mark = (x, z) => {
    if (x >= x0 && x < x0 + width && z >= z0 && z < z0 + depth) {
      solid[x - x0 + width * (z - z0)] = 1;
    }
  };
  markChildren(world, mark);
  for (const gate of record.gates.filter((shut) => shut !== open)) {
    markGate(world, gate, mark);
  }
  /** Every free cell reached from `start`. */
  const reach = ([sx, sz]: [number, number]): ((x: number, z: number) => boolean) => {
    const seen = flood(solid, width, depth, [sx - x0, sz - z0]);
    return (x, z) => seen[x - x0 + width * (z - z0)] === 1;
  };
  return { reach, outside: [x0, z0] as [number, number] };
};

/** The open square at the plan's middle, which a walker in through a gate reaches. */
const yardCentre = ({ record }: World): [number, number] => [
  Math.floor(((record.rect.x0 + record.rect.x1) / 2) * PER_METRE),
  Math.floor(((record.rect.z0 + record.rect.z1) / 2) * PER_METRE),
];

describe.each(PARITIES)('Holdout military complex, %s', (parity) => {
  it('takes one whole fill cell, its children inside its rectangle, and the fill builds nothing else there', () => {
    const { composition, record, children } = turnedBy(parity);
    const { cellMetres } = ask;
    const column = Math.floor((record.rect.x0 - scenario.bounds.x0) / cellMetres);
    const row = Math.floor((record.rect.z0 - scenario.bounds.z0) / cellMetres);
    const cellX0 = scenario.bounds.x0 + column * cellMetres;
    const cellZ0 = scenario.bounds.z0 + row * cellMetres;
    expect(record.rect.x1, 'the complex ends inside its cell along x').toBeLessThanOrEqual(cellX0 + cellMetres);
    expect(record.rect.z1, 'the complex ends inside its cell along z').toBeLessThanOrEqual(cellZ0 + cellMetres);
    expect(children.map(({ origin }) => origin.child).sort()).toEqual(ask.children.map(({ id }) => id).sort());
    for (const { building, origin } of children) {
      const { x0, z0, x1, z1 } = buildingFootprint(registry, building);
      const inside = x0 >= record.rect.x0 && z0 >= record.rect.z0 && x1 <= record.rect.x1 && z1 <= record.rect.z1;
      expect(inside, `${origin.child} stands inside the complex`).toBe(true);
    }
    const cells = composition.fills.flatMap(({ cells: filled }) => filled);
    expect(cells.find((cell) => cell.column === column && cell.row === row)?.outcome).toBe('held');
  });

  it('shuts its perimeter but for its gates, each of which opens it alone', () => {
    const world = turnedBy(parity);
    const { record } = world;
    expect(record.gates.length, 'the complex has more than one way in').toBeGreaterThan(1);
    const { reach, outside } = walkGrid(world, 'none');
    expect(reach(outside)(...yardCentre(world)), 'the yard is shut off with every gate closed').toBe(false);
    for (const gate of record.gates) {
      const opened = walkGrid(world, gate);
      expect(opened.reach(opened.outside)(...yardCentre(world)), `the yard opens through ${gate.child}`).toBe(true);
    }
  });

  it('lets a walker through each gate alone to every building entrance', () => {
    const world = turnedBy(parity);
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
    expect(entrances.length, 'the complex has buildings').toBeGreaterThan(1);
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
});
