// A roads ask on a small composed site: its through road, its joins, the ground it reserves and the anchors at its
// exits. Why a site routes its roads: `docs/decisions/0010-composed-sites.md`, "Road networks".
import { buildingFootprint, layoutBuildingSite, placementOf } from '@skelly/engine/internal/core/authoredPlacement.ts';
import {
  ComposedSiteRefusal,
  composedSiteIssues,
  composeLayout,
  gateOnLand,
} from '@skelly/engine/internal/core/composeLayout.ts';
import { frontDoorstep } from '@skelly/engine/internal/core/lotApproach.ts';
import type { Rect } from '@skelly/engine/internal/core/site.ts';
import { describe, expect, it } from 'vitest';
import { BOUNDS, CELL, fill, hall, load, PAVING, pool, scenarioWith } from './fixtures/fillSite.ts';

type Point = readonly [number, number];

const LANE = 'fixture_lane';
const WIDTH = 4;
const lane = (widthMetres = WIDTH, surface = PAVING) => [{ id: LANE, surface, widthMetres }];

const main = (joins: unknown[] = [{ kind: 'ask', ask: 'home' }]) => ({
  id: 'main',
  profile: LANE,
  maxGrade: 0.2,
  joins: [{ kind: 'through', along: [0.25, 0.75] }, ...joins],
});
const roads = (rows: unknown[] = [main()], id = 'roads') => ({ kind: 'roads', id, gridMetres: 2, roads: rows });

const exitAnchor = (minDistance = 0) => ({
  id: 'road_in',
  kind: 'exit',
  road: 'main',
  end: 0,
  minDistance,
  clearOf: [],
  spawnMarginMetres: 1,
  woodlandDensityFloor: 1,
});

/** Every half metre along a polyline. */
const samples = (points: readonly Point[]): Point[] =>
  points.slice(1).flatMap((to, i) => {
    const from = points[i]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.5));
    return Array.from(
      { length: steps + 1 },
      (_, s): Point => [from[0] + ((to[0] - from[0]) * s) / steps, from[1] + ((to[1] - from[1]) * s) / steps],
    );
  });
const strictlyIn = (rect: Rect, [x, z]: Point) => x > rect.x0 && x < rect.x1 && z > rect.z0 && z < rect.z1;
const onEdge = ([x, z]: Point): string | undefined =>
  (
    [
      ['w', x === BOUNDS.x0],
      ['e', x === BOUNDS.x1],
      ['n', z === BOUNDS.z0],
      ['s', z === BOUNDS.z1],
    ] as const
  ).find(([, on]) => on)?.[0];
const UNRESOLVED = /road_in/;
const OPPOSITE: Record<string, string> = { n: 's', s: 'n', e: 'w', w: 'e' };

describe('a through road', () => {
  const scenario = scenarioWith([roads()], { anchors: [exitAnchor()] });
  const { registry, issues } = load(scenario, undefined, undefined, lane());
  const { layout, composition, anchors } = composeLayout(1, registry, scenario);
  const record = composition.roads.find(({ road }) => road === 'main')!;
  const through = layout.tracks[record.joins.find(({ target }) => target === 'through')!.track!]!;

  it('leaves by exits on opposite sides of the bounds, its road running from one to the other', () => {
    expect(issues).toEqual([]);
    const sides = record.exits.map((exit) => onEdge(exit));
    expect(sides).toHaveLength(2);
    expect(sides[0]).toBeDefined();
    expect(sides[1]).toBe(OPPOSITE[sides[0]!]);
    expect([through.points[0], through.points.at(-1)]).toEqual(record.exits);
  });

  it('joins the home to the network laid before it', () => {
    expect(record.joins.find(({ target }) => target === 'home')?.outcome).toBe('joined');
  });

  it('stands an exit anchor on its road where the road leaves the bounds', () => {
    // An anchor names its half-metre column.
    const [x, , z] = anchors.road_in!.map((cell) => cell / 2) as [number, number, number];
    expect(Math.hypot(x - record.exits[0]![0], z - record.exits[0]![1])).toBeLessThanOrEqual(1);
  });
});

it('keeps a fill placed after the road off the ground the road reserved', () => {
  // Halls nearly as wide as a cell, so a cell the road crosses has no room for one that misses the road by chance.
  const scenario = scenarioWith([roads(), fill({ rest: { pool: 'halls', emptyShare: 0 } })]);
  const { registry, issues } = load(
    scenario,
    [pool('halls', [{ id: 'fixture_hall', weight: 1 }])],
    [hall('fixture_hall', [60, 60])],
    lane(),
  );
  expect(issues).toEqual([]);
  const { layout } = composeLayout(1, registry, scenario);
  const filled = layout.buildings.slice(1).map((building) => buildingFootprint(registry, building));
  expect(filled.length).toBeGreaterThan(0);
  const along = samples(layout.tracks[0]!.points);
  for (const rect of filled) {
    expect(along.some((point) => strictlyIn(rect, point))).toBe(false);
  }
});

it('refuses the site when a class lays no through road', () => {
  // A road wider than the land leaves no exit a road can leave by.
  const scenario = scenarioWith([roads()]);
  const { registry } = load(scenario, undefined, undefined, lane(BOUNDS.x1 - BOUNDS.x0));
  expect(() => composeLayout(1, registry, scenario)).toThrow(ComposedSiteRefusal);
});

it('throws when an exit anchor finds no room along its road', () => {
  // No column anywhere stands this far from the start.
  const scenario = scenarioWith([roads()], { anchors: [exitAnchor(10 * (BOUNDS.x1 - BOUNDS.x0))] });
  const { registry } = load(scenario, undefined, undefined, lane());
  expect(() => composeLayout(1, registry, scenario)).toThrow(UNRESOLVED);
});

describe('a roads ask names only what it can reach', () => {
  it.each([
    ['a class id used twice', [roads([main(), main([])])], [], 'asks[1].roads[1].id'],
    ['a profile that does not exist', [roads([{ ...main(), profile: 'no_lane' }])], [], 'asks[1].roads[0].profile'],
    [
      'two through roads in a class',
      [roads([{ ...main(), joins: [...main().joins, { kind: 'through', along: [0, 1] }] }])],
      [],
      'asks[1].roads[0].joins',
    ],
    [
      'a fill join before its fill',
      [roads([main([{ kind: 'fill', ask: 'land', share: 1 }])]), fill()],
      [],
      'asks[1].roads[0].joins[1].ask',
    ],
    [
      'an ask join to an ask that does not come before it',
      [roads([main([{ kind: 'ask', ask: 'nowhere' }])])],
      [],
      'asks[1].roads[0].joins[1].ask',
    ],
    [
      'an exit anchor naming a class with no through road',
      [roads([{ ...main(), joins: [{ kind: 'ask', ask: 'home' }] }])],
      [exitAnchor()],
      'anchors[0].road',
    ],
  ])('reports %s', (_, asks, anchors, path) => {
    const scenario = scenarioWith(asks, anchors.length > 0 ? { anchors } : {});
    const { registry } = load(scenario, undefined, undefined, lane());
    expect(composedSiteIssues(registry, scenario).map(([at]) => at)).toContainEqual(expect.stringContaining(path));
  });

  it('reports a profile whose surface keeps its rises square, which would leave a stair along the road', () => {
    const scenario = scenarioWith([roads()]);
    const { registry } = load(scenario, undefined, undefined, lane(WIDTH, 'fixture_solid'));
    const profileIssues = composedSiteIssues(registry, scenario).filter(([at]) => at === '.asks[1].roads[0].profile');
    expect(profileIssues).toHaveLength(1);
    // The paving's own profile names the same lane and passes, so only its surface differs here.
    const paved = load(scenario, undefined, undefined, lane()).registry;
    expect(composedSiteIssues(paved, scenario).filter(([at]) => at === '.asks[1].roads[0].profile')).toEqual([]);
  });
});

describe('a compound gate', () => {
  const bounds: Rect = { x0: 0, z0: 0, x1: 100, z1: 100 };
  it('opens onto the land when a road has room past its mouth', () => {
    expect(gateOnLand(bounds, WIDTH, { at: [50, 2], side: 's' })).toBe(true);
  });
  it('opens off the land when it faces the bounds edge it stands by', () => {
    expect(gateOnLand(bounds, WIDTH, { at: [50, 2], side: 'n' })).toBe(false);
  });
});

// A straight road through the middle of flat land, on the line between two columns or rows of fill cells, so the cells
// beside it lie on its two opposite sides, each holding a hut that fits in every turn. A hut beside the road fronts
// it: on each side the front faces the other way, so no turn the draw would give anyway passes on both.
describe('a fill building beside a road laid before it', () => {
  const scenario = scenarioWith([roads([{ ...main([]), joins: [{ kind: 'through', along: [0.5, 0.5] }] }]), fill()]);
  const { registry } = load(scenario, undefined, undefined, lane());
  const { layout, composition } = composeLayout(1, registry, scenario);
  const [[ax, az], [bx, bz]] = [layout.tracks[0]!.points[0]!, layout.tracks[0]!.points.at(-1)!];
  /** The road runs along z at x = 0, or along x at z = 0; the unit step from a cell's centre toward it. */
  const towardRoad = ([x, z]: Point): Point => (ax === bx ? [-Math.sign(x), 0] : [0, -Math.sign(z)]);
  const beside = layout.buildings.flatMap((building, index) => {
    const origin = composition.buildings[index]!;
    if (origin.role !== 'cell') {
      return [];
    }
    const centre: Point = [BOUNDS.x0 + (origin.cell[0] + 0.5) * CELL, BOUNDS.z0 + (origin.cell[1] + 0.5) * CELL];
    if (Math.abs(ax === bx ? centre[0] : centre[1]) > CELL) {
      return [];
    }
    const site = layoutBuildingSite(1, scenario, index);
    const step = frontDoorstep(registry, placementOf(registry, building, scenario.lootContext, site))!;
    return [{ toward: towardRoad(centre), normal: [step.normal[0], step.normal[1]] as Point }];
  });

  it('lays the road straight through the middle', () => {
    expect(ax === bx ? [ax, bx] : [az, bz]).toEqual([0, 0]);
  });

  it('fronts the road on both of its sides', () => {
    expect(new Set(beside.map(({ toward }) => toward.join())).size).toBe(2);
    expect(beside.filter(({ toward, normal }) => toward.join() !== normal.join())).toEqual([]);
  });
});
