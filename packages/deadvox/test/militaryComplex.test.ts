// Holdout's military complex as a seed composes it: one whole fill cell, a perimeter shut but for its gates, and every
// building reachable from each gate. Why the complex is a compound: `docs/holdout.md`, "Large sites".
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

const composed = (seed: number) => {
  const { registry } = startupContent();
  const scenario = registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite') {
    throw new Error('Holdout is a composed site');
  }
  const ask = scenario.asks.find((candidate) => candidate.id === COMPLEX);
  if (ask?.kind !== 'compound') {
    throw new Error('Holdout asks for the military complex as a compound');
  }
  const { layout, composition } = composeLayout(seed, registry, scenario);
  const record = composition.compounds.find((compound) => compound.ask === COMPLEX);
  if (!record) {
    throw new Error(`seed ${seed} placed no military complex`);
  }
  const children = layout.buildings.flatMap((building, index) => {
    const origin = composition.buildings[index];
    return origin?.role === 'compound' && origin.ask === COMPLEX ? [{ building, origin }] : [];
  });
  return { registry, scenario, ask, layout, composition, record, children };
};

/**
 * The compound's ground as a walker meets it, a block a cell over its rectangle and a margin round it: solid where a
 * child's blocks stand in a body's courses. Furniture is left out, doors and hulks alike, so a path is only as sound as
 * the shells' openings; and `shut` gates are filled in.
 */
const walkGrid = (world: ReturnType<typeof composed>, shut: boolean) => {
  const { registry, scenario, record, children } = world;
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
  if (shut) {
    for (const { at, side, widthMetres } of record.gates) {
      const across = side === 'n' || side === 's';
      const along = (across ? at[0] : at[1]) * PER_METRE;
      const half = (widthMetres * PER_METRE) / 2;
      // The gate's line of cells, just inside the plan's edge on its side.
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

describe.each([11, 73])('Holdout military complex (seed %s)', (seed) => {
  it('takes one whole fill cell, its children inside its rectangle, and the fill builds nothing else there', () => {
    const { registry, scenario, ask, composition, record, children } = composed(seed);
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

  it('shuts its perimeter but for its gates', () => {
    const world = composed(seed);
    const { record } = world;
    expect(record.gates.length).toBeGreaterThan(0);
    const { reach, outside } = walkGrid(world, true);
    const reached = reach(outside);
    const centre: [number, number] = [
      Math.floor(((record.rect.x0 + record.rect.x1) / 2) * PER_METRE),
      Math.floor(((record.rect.z0 + record.rect.z1) / 2) * PER_METRE),
    ];
    // The square at the plan's middle is open yard, so a walker reaching it would show the fence open.
    expect(reached(...centre), 'the yard is shut off with every gate closed').toBe(false);
    expect(walkGrid(world, false).reach(outside)(...centre), 'the yard opens through the gates').toBe(true);
  });

  it('lets a walker through each gate to every building door', () => {
    const world = composed(seed);
    const { registry, record, children } = world;
    const doors = children.flatMap(({ building, origin }) => {
      const { template, origin: at, turn } = placementOf(registry, building);
      const entrance = template.access?.entrance;
      if (origin.part !== 'building' || !entrance) {
        return [];
      }
      const [u, v] = turned(template.size, turn, entrance[0], entrance[2]);
      return [{ child: origin.child, cell: [at[0] + u, at[2] + v] as [number, number] }];
    });
    expect(doors.length, 'the complex has buildings with doors').toBeGreaterThan(1);
    const { reach } = walkGrid(world, false);
    for (const gate of record.gates) {
      const [nx, nz] = ({ n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] } as const)[gate.side];
      const reached = reach([Math.floor(gate.at[0] * PER_METRE + nx), Math.floor(gate.at[1] * PER_METRE + nz)]);
      for (const { child, cell } of doors) {
        expect(reached(...cell), `${child} from ${gate.id}`).toBe(true);
      }
    }
  });
});
