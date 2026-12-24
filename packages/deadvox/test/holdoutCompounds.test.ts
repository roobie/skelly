// Holdout's large sites: each compound is shut with its gates closed, closes each barrier inside it but at its
// openings, and has every building reachable through each gate alone; the military complex keeps the strip inside its
// perimeter clear and its guard towers can be climbed; each compound takes one whole fill cell of the land a seed
// composes; and each great prize stands once in every run, in its large site, and ranks a tier above the site's other
// buildings. Why a large site is a compound: `docs/holdout.md`, "Large sites".
import { buildingFootprint, placementOf } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import type { CitySite } from '@skelly/engine/internal/core/citySite.ts';
import { climbCertificate } from '@skelly/engine/internal/core/climbCertificate.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { LOOT_TIERS, withLootDepth } from '@skelly/engine/internal/core/loot.ts';
import { askPools, askTemplates } from '@skelly/engine/internal/core/scenarioComposition.ts';
import { ScenarioRouteSpace } from '@skelly/engine/internal/core/scenarioRoute.ts';
import type { ComposedSiteDef, CompoundAskDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { MapAssemblyDef, MapPoolDef } from '@skelly/engine/internal/core/schema.ts';
import {
  type CompiledTemplate,
  compileAssembly,
  compileMapPiece,
  compileTemplate,
  kitSlotChoices,
  turned,
} from '@skelly/engine/internal/core/templates.ts';
import { makeScale } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { sweepGroup } from './sweeps.ts';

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

type Composed = ReturnType<typeof composeLayout>;
/** Composes a seed's land for a compound, once per seed and land. */
type Land = (ask: CompoundAskDef, seed: number) => Composed;

const memo = (compose: (ask: CompoundAskDef, seed: number) => Composed): Land => {
  const done = new Map<string, Composed>();
  return (ask, seed) => {
    const key = `${ask.id}:${seed}`;
    if (!done.has(key)) {
      done.set(key, compose(ask, seed));
    }
    return done.get(key)!;
  };
};

/** The seed's whole Holdout land, composed once for every compound walked in it. */
const wholeLand = memo((_ask, seed) => composeLayout(seed, registry, scenario));

/** Cells along each side of a plan's land: enough that some cell and turn give the plan a gate opening onto land. */
const PLAN_LAND_CELLS = 3;

/**
 * The compound alone in one cell of a small flat land of Holdout's grid, its start at its gate: the plan as a seed
 * places and turns it, without composing the whole land. The land is more than its one cell because the game refuses a
 * plan whose every gate opens off the land, and a one-cell land puts every gate at its edge. Its walks read only its
 * own children, so the rest of the land changes none of them.
 */
const planLand = memo((ask, seed) => {
  const { x0, z0 } = scenario.bounds;
  const span = PLAN_LAND_CELLS * ask.cellMetres;
  const site: ComposedSiteDef = {
    ...scenario,
    bounds: { x0, z0, x1: x0 + span, z1: z0 + span },
    relief: undefined,
    woodlands: [],
    start: { ask: ask.id, stand: 'door' },
    asks: [{ ...ask, chance: undefined, distance: undefined }],
    links: [],
    anchors: [],
    population: { ...scenario.population, roaming: [] },
    eventRules: [],
    waves: undefined,
    guarantee: {},
  };
  return composeLayout(seed, registry, site);
});

/** One compound as the seed placed it: its record and its children's layout buildings. */
const composed = (land: Land, ask: CompoundAskDef, seed: number) => {
  const { layout, composition } = land(ask, seed);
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

/** The compound of the first seed whose plan stands in a turn that `wanted` accepts, found when a case first asks. */
const standing = (land: Land, ask: CompoundAskDef, wanted: (turn: number) => boolean, what: string) => {
  for (let seed = 1; seed <= SEARCH; seed++) {
    if (land(ask, seed).composition.absent.includes(ask.id)) {
      continue;
    }
    const world = composed(land, ask, seed);
    if (wanted(world.record.turn)) {
      return { ...world, seed };
    }
  }
  throw new Error(`no seed up to ${SEARCH} stands ${ask.id} ${what}`);
};

const turnedBy = (land: Land, ask: CompoundAskDef, parity: Parity) =>
  standing(land, ask, (turn) => turn % 2 === PARITIES.indexOf(parity), parity);

type World = ReturnType<typeof composed>;
type Gate = World['record']['gates'][number];

type Child = World['children'][number];

/** The block cells, in x and z, where a child's blocks stand in a body's courses over its own levelled floor. */
const bodyCells = ({ building }: Child): [number, number][] => {
  const { template, origin, turn } = placementOf(registry, building);
  const [sx, sy, sz] = template.size;
  const groundCourse = building.position[1] * PER_METRE;
  // The template's layers that stand in a body's courses above the ground course.
  const lowest = Math.max(0, groundCourse + 1 - origin[1]);
  const highest = Math.min(sy - 1, groundCourse + BODY_COURSES - origin[1]);
  const cells: [number, number][] = [];
  for (let y = lowest; y <= highest; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        if (template.blocks[x + sx * (z + sz * y)] !== 0) {
          const [u, v] = turned(template.size, turn, x, z);
          cells.push([origin[0] + u, origin[2] + v]);
        }
      }
    }
  }
  return cells;
};

/** A child's footprint in block cells, minimum inclusive and maximum exclusive. */
const blockFootprint = ({ building }: Child) => {
  const { x0, z0, x1, z1 } = buildingFootprint(registry, building);
  return { x0: x0 * PER_METRE, z0: z0 * PER_METRE, x1: x1 * PER_METRE, z1: z1 * PER_METRE };
};

type Mark = (x: number, z: number) => void;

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

/** A child's whole footprint, as if solid. */
const markFootprint = (child: Child, mark: Mark) => {
  const { x0, z0, x1, z1 } = blockFootprint(child);
  for (let z = z0; z < z1; z++) {
    for (let x = x0; x < x1; x++) {
      mark(x, z);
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
 * child's blocks stand in a body's courses, across every gate but `open`, and over the whole footprint of each `barred`
 * child. Furniture is air, doors and parked hulks alike, so the walk tests the shells and the barriers, not the clutter
 * inside them.
 */
const walkGrid = (world: World, open: Gate | 'none', barred: readonly Child[] = []) => {
  const { record, children } = world;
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
  for (const child of children) {
    for (const [x, z] of bodyCells(child)) {
      mark(x, z);
    }
  }
  for (const child of barred) {
    markFootprint(child, mark);
  }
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

/** The block cell just outside a gate's mouth. */
const outsideGate = (gate: Gate): [number, number] => {
  const [nx, nz] = ({ n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] } as const)[gate.side];
  return [
    Math.floor(gate.at[0] * PER_METRE + (nx < 0 ? -1 : 0)),
    Math.floor(gate.at[1] * PER_METRE + (nz < 0 ? -1 : 0)),
  ];
};

/** Whether a walker could pass straight through a child's footprint, along x or along z, between its blocks. */
const opensThrough = (child: Child): boolean => {
  const { x0, z0, x1, z1 } = blockFootprint(child);
  const solid = new Set(bodyCells(child).map(([x, z]) => `${x},${z}`));
  const free = (from: number, to: number, cell: (step: number) => string) => {
    for (let step = from; step < to; step++) {
      if (solid.has(cell(step))) {
        return false;
      }
    }
    return true;
  };
  for (let x = x0; x < x1; x++) {
    if (free(z0, z1, (z) => `${x},${z}`)) {
      return true;
    }
  }
  for (let z = z0; z < z1; z++) {
    if (free(x0, x1, (x) => `${x},${z}`)) {
      return true;
    }
  }
  return false;
};

/**
 * The compound's barriers, each the perimeter and gate children whose footprints touch one another, with their
 * extent in block cells; the one that reaches the plan's edge is its perimeter, and the rest stand inside it.
 */
const barriers = (world: World) => {
  const pieces = world.children
    .filter(({ origin }) => origin.part === 'perimeter' || origin.part === 'gate')
    .map((child) => ({
      child,
      footprint: blockFootprint(child),
    }));
  const groups: (typeof pieces)[] = [];
  for (const piece of pieces) {
    const touching = groups.filter((group) =>
      group.some(
        ({ footprint: other }) =>
          piece.footprint.x0 <= other.x1 &&
          other.x0 <= piece.footprint.x1 &&
          piece.footprint.z0 <= other.z1 &&
          other.z0 <= piece.footprint.z1,
      ),
    );
    const merged = [piece, ...touching.flat()];
    groups.splice(0, groups.length, ...groups.filter((group) => !touching.includes(group)), merged);
  }
  const { rect } = world.record;
  return groups.map((group) => {
    const extent = {
      x0: Math.min(...group.map(({ footprint }) => footprint.x0)),
      z0: Math.min(...group.map(({ footprint }) => footprint.z0)),
      x1: Math.max(...group.map(({ footprint }) => footprint.x1)),
      z1: Math.max(...group.map(({ footprint }) => footprint.z1)),
    };
    const perimeter =
      extent.x0 === rect.x0 * PER_METRE &&
      extent.z0 === rect.z0 * PER_METRE &&
      extent.x1 === rect.x1 * PER_METRE &&
      extent.z1 === rect.z1 * PER_METRE;
    return { pieces: group.map(({ child }) => child), extent, perimeter };
  });
};

it('Holdout asks for its large sites as compounds', () => {
  expect(compounds.length, 'the case table below walks every compound Holdout asks for').toBeGreaterThan(0);
});

const CASES = compounds.flatMap((ask) => PARITIES.map((parity) => [ask.id, parity, ask] as const));

sweepGroup('Holdout compounds in the land a seed composes', () => {
  describe.each(CASES)('Holdout compound %s, %s', (_, parity, ask) => {
    it('takes one whole fill cell, its children inside its rectangle, and the fill builds nothing else there', () => {
      const { composition, record, children } = turnedBy(wholeLand, ask, parity);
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
  });
});

describe.each(CASES)("Holdout compound %s's plan, %s", (_, parity, ask) => {
  it('has more than one way in, and with every gate shut a walker outside reaches no cell of its plan', () => {
    const world = turnedBy(planLand, ask, parity);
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

  it('closes each barrier inside its perimeter everywhere but at its openings', () => {
    const world = turnedBy(planLand, ask, parity);
    const inner = barriers(world).filter(({ perimeter }) => !perimeter);
    expect(inner.length, 'the compound has a barrier inside its perimeter').toBeGreaterThan(0);
    const gate = world.record.gates[0]!;
    const start = outsideGate(gate);
    for (const { pieces, extent } of inner) {
      const openings = pieces.filter(opensThrough);
      const within = (reached: (x: number, z: number) => boolean) => {
        const found: string[] = [];
        for (let z = extent.z0; z < extent.z1; z++) {
          for (let x = extent.x0; x < extent.x1; x++) {
            if (reached(x, z)) {
              found.push(`${x / PER_METRE},${z / PER_METRE}`);
            }
          }
        }
        return found;
      };
      const names = pieces.map(({ origin }) => origin.child).join(', ');
      expect(openings.length, `${names} is more than its openings`).toBeLessThan(pieces.length);
      expect(within(walkGrid(world, gate).reach(start)).length, `a walker gets inside ${names}`).toBeGreaterThan(0);
      expect(
        within(walkGrid(world, gate, openings).reach(start)).slice(0, 8),
        `cells inside ${names} a walker reaches with its openings shut`,
      ).toEqual([]);
    }
  });

  it('lets a walker through each gate alone to every building entrance', () => {
    const world = turnedBy(planLand, ask, parity);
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
      // Every other gate shut, so no walker comes round through another.
      const reached = walkGrid(world, gate).reach(outsideGate(gate));
      for (const { child, cell } of entrances) {
        expect(reached(...cell), `${child} from ${gate.child}`).toBe(true);
      }
    }
  });
});

/** How far inside its perimeter the plan keeps the ground clear, so a walker can go all the way round. */
const STRIP_METRES = 4;
/** The perimeter's own course, on the plan's edge, outside the strip. */
const FENCE_METRES = 0.5;

/** The children that are not the perimeter and stand, in part or whole, in the strip inside it. */
const inStrip = (world: World): string[] => {
  const outer = new Set(barriers(world).flatMap(({ pieces, perimeter }) => (perimeter ? pieces : [])));
  const { rect } = world.record;
  const depth = FENCE_METRES + STRIP_METRES;
  return world.children
    .filter((child) => !outer.has(child))
    .filter(({ building }) => {
      const { x0, z0, x1, z1 } = buildingFootprint(registry, building);
      return x0 < rect.x0 + depth || z0 < rect.z0 + depth || x1 > rect.x1 - depth || z1 > rect.z1 - depth;
    })
    .map(({ origin }) => origin.child!);
};

const TURNS = [0, 1, 2, 3] as const;
const TOWER = 'military_guard_tower';

/** The cell of a tower's entrance, under its cab at the ladder's foot, in blocks. */
const footOf = (tower: Child): Vec3 => {
  const { template, origin, turn } = placementOf(registry, tower.building);
  const [x, y, z] = template.access!.entrance!;
  const [u, v] = turned(template.size, turn, x, z);
  const [ox, oy, oz] = origin;
  return [ox + u, oy + y, oz + v];
};

/** The route space of the seed's land with every piece standing in `tower`'s footprint loaded. */
const towerSpace = (ask: CompoundAskDef, seed: number, tower: Child) => {
  const site = new AuthoredSite(seed, registry, makeScale(0.5), planLand(ask, seed).layout);
  const space = new ScenarioRouteSpace(site as unknown as CitySite);
  const { template, origin } = placementOf(registry, tower.building);
  const [, height] = template.size;
  const [, base] = origin;
  const { x0, z0, x1, z1 } = blockFootprint(tower);
  for (let y = base; y < base + height; y++) {
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) {
        space.blocked(x, y, z);
      }
    }
  }
  const pieces = [...space.entities.all].filter(({ pos: [x, , z] }) => x >= x0 && x < x1 && z >= z0 && z < z1);
  return { space, pieces, footprint: { x0, z0, x1, z1 } };
};

/** Why the player could not climb `tower` from its foot to a standing spot on its deck, if they could not. */
const climbIssue = (ask: CompoundAskDef, seed: number, tower: Child): string | undefined => {
  const { space, pieces, footprint } = towerSpace(ask, seed, tower);
  const [ladder] = pieces
    .filter((piece) => space.entities.defOf(piece).climbable)
    .sort(({ pos: [, a] }, { pos: [, b] }) => a - b);
  const hatch = pieces.find((piece) => space.entities.defOf(piece).door?.hatch);
  if (!(ladder && hatch)) {
    return 'no ladder under a hatch';
  }
  const [x, y, z] = footOf(tower);
  const lower: Vec3 = [x + 0.5, y, z + 0.5];
  const [, hatchY] = hatch.pos;
  const [, hatchHeight] = hatch.size;
  const placement = placementOf(registry, tower.building);
  const climbSpace = {
    entities: space.entities,
    entityAt: (at: Readonly<Vec3>) => space.entities.at(...(at as Vec3)),
    clear: (at: Readonly<Vec3>) => space.clear(at),
    solid: (cell: Readonly<Vec3>) => space.blocked(...(cell as Vec3)),
    standing: (at: Readonly<Vec3>) => space.standing(at),
    sweep: (from: Readonly<Vec3>, to: Readonly<Vec3>, supported?: boolean) => space.sweep(from, to, supported),
    connected: (from: Readonly<Vec3>, to: Readonly<Vec3>) => space.path(from, to, { placement }) !== undefined,
  };
  let issue: string | undefined = 'no standing spot on the deck';
  for (let cz = footprint.z0 + 0.5; cz < footprint.z1; cz++) {
    for (let cx = footprint.x0 + 0.5; cx < footprint.x1; cx++) {
      const upper: Vec3 = [cx, hatchY + hatchHeight, cz];
      if (space.standing(upper)) {
        issue = climbCertificate(climbSpace, { ladder: ladder.pos, upper, lower });
        if (issue === undefined) {
          return undefined;
        }
      }
    }
  }
  return issue;
};

const military = compounds.find(({ children }) => children.some(({ template }) => template === TOWER))!;

describe.each(TURNS)("the military complex's plan, turn %i", (turn) => {
  const turnedWorld = () => standing(planLand, military, (seen) => seen === turn, `in turn ${turn}`);

  it('keeps the strip inside its whole perimeter clear of every child', () => {
    const world = turnedWorld();
    expect(barriers(world).filter(({ perimeter }) => perimeter).length, 'one barrier reaches round the plan').toBe(1);
    expect(inStrip(world)).toEqual([]);
  });

  it('lets each guard tower be walked to from every gate and climbed from its foot to its cab', () => {
    const world = turnedWorld();
    const towers = world.children.filter(({ building }) => placementOf(registry, building).template.id === TOWER);
    expect(towers.length, 'the complex has guard towers').toBeGreaterThan(0);
    for (const tower of towers) {
      const [x, , z] = footOf(tower);
      for (const gate of world.record.gates) {
        const reached = walkGrid(world, gate).reach(outsideGate(gate));
        expect(reached(x, z), `${tower.origin.child} from ${gate.child}`).toBe(true);
      }
      expect(climbIssue(military, world.seed, tower), tower.origin.child!).toBeUndefined();
    }
  });
});

type Registry = typeof registry;

/**
 * Every way `asks` can place one of `prizes` other than by naming it: a row of a pool an ask draws from, or a slot of
 * any building they place, followed down through nested assemblies, each with the path that reaches it.
 */
const unnamedPlacements = (
  content: Registry,
  asks: readonly ComposedSiteDef['asks'][number][],
  prizes: ReadonlySet<string>,
): string[] => {
  const found: string[] = [];
  const walked = new Set<string>();
  const walkSlots = (id: string, via: string) => {
    if (walked.has(id)) {
      return;
    }
    walked.add(id);
    for (const slot of content.mapAssemblies.get(id)?.slots ?? []) {
      for (const { ref } of kitSlotChoices(content, slot)) {
        if (ref.kind === 'assembly') {
          reach(ref.id, `${via} > ${id} slot ${slot.id}`);
        }
      }
    }
  };
  const reach = (id: string, via: string) => {
    if (prizes.has(id)) {
      found.push(`${via}: ${id}`);
    }
    walkSlots(id, via);
  };
  for (const ask of asks) {
    for (const template of askTemplates(ask)) {
      walkSlots(template, `ask ${ask.id}`);
    }
    for (const pool of askPools(ask)) {
      for (const { ref } of content.mapPools.get(pool)?.choices ?? []) {
        reach(ref.id, `ask ${ask.id} pool ${pool}`);
      }
    }
  }
  return found;
};

/** The land's great prizes, each by the brief its buildings answer. */
const PRIZES = [
  { prize: 'the closed laboratory', brief: 'research_block' },
  { prize: 'the armoury', brief: 'armoury' },
] as const;

/** A compound child's template, or each one its pool may draw, compiled. */
const childTemplates = ({ template, pool }: CompoundAskDef['children'][number]): CompiledTemplate[] => {
  const ids = template === undefined ? registry.mapPools.get(pool!)!.choices.map(({ ref }) => ref.id) : [template];
  return ids.map((id) => {
    const assembly = registry.mapAssemblies.get(id);
    if (assembly) {
      return compileAssembly(registry, assembly, { seed: 1, siteId: 'holdout' });
    }
    const piece = registry.mapPieces.get(id);
    return piece ? compileMapPiece(registry, piece) : compileTemplate(registry, registry.templates.get(id)!);
  });
};

/**
 * The highest tier rank of any container or ground loot point of the template, placed as Holdout places it:
 * in the land's tier, but where a range the template hands down reaches the point
 * (`packages/engine/src/core/authoredPlacement.ts`, `placementOf`).
 */
const deepestRank = (template: CompiledTemplate): number =>
  Math.max(
    -1,
    ...[
      ...template.pieces.filter(({ furniture }) => registry.furniture.get(furniture)?.container !== undefined),
      ...(template.groundLoot ?? []),
    ].map(({ lootDepth }) => LOOT_TIERS.indexOf(withLootDepth(scenario.lootContext, lootDepth).tier)),
  );

describe.each(PRIZES)('$prize', ({ brief }) => {
  /** The prize's assemblies, the ones that answer its brief. */
  const prizes = new Set(
    [...registry.mapAssemblies.values()].filter((assembly) => assembly.brief === brief).map(({ id }) => id),
  );

  it('stands in no pool Holdout draws from and no slot of what it places, so nothing but its ask adds one', () => {
    expect(prizes.size, 'some assembly answers the prize').toBeGreaterThan(0);
    expect(scenario.asks.flatMap(askPools).length, 'Holdout draws from some pool').toBeGreaterThan(0);
    expect(unnamedPlacements(registry, scenario.asks, prizes)).toEqual([]);
  });

  it('is named by exactly one ask, as a child of a large site, so every run holds one', () => {
    const named = scenario.asks.flatMap((ask): { ask: string; kind: string; child: string | null }[] => {
      if (ask.kind === 'compound') {
        return ask.children
          .filter(({ template }) => template !== undefined && prizes.has(template))
          .map(({ id }) => ({ ask: ask.id, kind: ask.kind, child: id }));
      }
      const placed = ask.kind === 'place' && ask.template !== undefined && prizes.has(ask.template);
      return placed ? [{ ask: ask.id, kind: ask.kind, child: null }] : [];
    });
    expect(named, 'the asks that name the prize').toEqual([expect.objectContaining({ kind: 'compound' })]);
    const holder = compounds.find(({ id }) => id === named[0]!.ask)!;
    expect(holder.chance, 'no run lacks the site that holds it').toBeUndefined();
  });

  it('ranks a tier above any other building of its large site, so it stays the find worth the crossing', () => {
    const site = compounds.find(({ children }) => children.some(({ template }) => prizes.has(template ?? '')))!;
    const ranks = site.children.map((child) => ({
      id: child.id,
      prize: prizes.has(child.template ?? ''),
      rank: Math.max(...childTemplates(child).map(deepestRank)),
    }));
    const top = Math.max(...ranks.filter(({ prize }) => prize).map(({ rank }) => rank));
    expect(top, 'the prize holds loot').toBeGreaterThanOrEqual(0);
    expect(ranks.filter((child) => !child.prize && child.rank >= top).map(({ id }) => id)).toEqual([]);
  });
});

it('finds a prize a drawn building holds through nested slots, by choice and by slot pool', () => {
  const prize = [...registry.mapAssemblies.values()].find((assembly) => assembly.brief === PRIZES[0].brief)!;
  const shell = [...registry.mapAssemblies.values()].find((assembly) => assembly.brief === undefined)!;
  const slot = { id: 'nested', at: [0, 0, 0] as [number, number, number], size: shell.size, turn: 0 as const };
  const assemblies: MapAssemblyDef[] = [
    {
      ...shell,
      id: 'fixture_outer',
      slots: [{ ...slot, choices: [{ ref: { kind: 'assembly', id: 'fixture_inner' }, weight: 1 }] }],
    },
    { ...shell, id: 'fixture_inner', slots: [{ ...slot, pool: 'fixture_slot_pool' }] },
  ];
  const pool = (id: string, ref: string): MapPoolDef => ({
    id,
    choices: [{ ref: { kind: 'assembly', id: ref }, weight: 1 }],
  });
  const content: Registry = {
    ...registry,
    mapAssemblies: new Map([
      ...registry.mapAssemblies,
      ...assemblies.map((assembly) => [assembly.id, assembly] as const),
    ]),
    mapPools: new Map([
      ...registry.mapPools,
      ...[pool('fixture_ask_pool', 'fixture_outer'), pool('fixture_slot_pool', prize.id)].map(
        (row) => [row.id, row] as const,
      ),
    ]),
  };
  const ask = { kind: 'place' as const, id: 'fixture_ask', pool: 'fixture_ask_pool', supplies: [] };
  expect(unnamedPlacements(content, [ask], new Set([prize.id]))).toEqual([
    `ask fixture_ask pool fixture_ask_pool > fixture_outer slot nested > fixture_inner slot nested: ${prize.id}`,
  ]);
});
