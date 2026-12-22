import { authoredLayoutIssues, inPolygon } from '@skelly/engine/internal/core/authoredLayout.ts';
import { buildingFootprint } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { LOT_APRON_M, LOT_REACH_M, profileHeight } from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { bodyOverlapsTerrain, stepBody } from '@skelly/engine/internal/core/physics.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import type { Rect } from '@skelly/engine/internal/core/site.ts';
import { layoutGround, layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { parkedOutline } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { deepWater, waterAtFeet, waterMotion } from '@skelly/engine/internal/core/water.ts';
import { createSession, IDLE, PHYSICS_RATE } from '@skelly/engine/session';
import { createPlayerBody, physicsFor } from '@skelly/engine/sim';
import { CHUNK, makeScale, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { terrainFor } from './fixtures/terrain.ts';
import { sweepGroup } from './sweeps.ts';

// Holdout's relief, drawn per seed: these hold for every seed, so they sweep a few. See
// `packages/deadvox/docs/holdout.md`, "Relief".
const SEEDS = [3, 11, 29, 73, 101, 257];

const holdout = () => {
  const { registry } = startupContent();
  const scenario = registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite' || !scenario.relief) {
    throw new Error('Holdout needs a composed scenario with a relief');
  }
  return { registry, scenario: scenario as ComposedSiteDef & { relief: NonNullable<ComposedSiteDef['relief']> } };
};

const grow = (rect: Rect, by: number): Rect => ({
  x0: rect.x0 - by,
  z0: rect.z0 - by,
  x1: rect.x1 + by,
  z1: rect.z1 + by,
});
const inside = (rect: Rect, x: number, z: number): boolean =>
  x >= rect.x0 && x < rect.x1 && z >= rect.z0 && z < rect.z1;

const builtGround = (registry: ReturnType<typeof startupContent>['registry'], seed: number, layout: SiteLayoutDef) =>
  createAuthoredGround(layoutGround(registry, seed, layout, layoutPieces(registry, seed, layout)));

/**
 * Whether a point is open land: a building or parked vehicle stands on its footprint and its apron holds that floor,
 * and shores turn the ground to sand. A lot's blend past its apron is open land, which a walker must be able to climb.
 */
const openLand = (registry: ReturnType<typeof startupContent>['registry'], layout: SiteLayoutDef) => {
  const held = [
    ...layout.buildings.map((building) => grow(buildingFootprint(registry, building), LOT_APRON_M)),
    ...(layout.vehicles ?? []).map((vehicle) => grow(parkedOutline(registry, vehicle), LOT_APRON_M)),
  ];
  const wet = (layout.water ?? []).flatMap(({ polygon, shore }) =>
    [-shore - 1, 0, shore + 1].flatMap((dx) => [-shore - 1, 0, shore + 1].map((dz) => ({ polygon, dx, dz }))),
  );
  return (x: number, z: number): boolean =>
    !(
      held.some((rect) => inside(rect, x, z)) || wet.some(({ polygon, dx, dz }) => inPolygon([x + dx, z + dz], polygon))
    );
};

const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** The columns a walk is read at: the land on a coarse grid, and every column of each lot's blend, where a lot's floor
 * meets the slope. */
const walkColumns = (registry: ReturnType<typeof startupContent>['registry'], layout: SiteLayoutDef): Set<string> => {
  const columns = new Set<string>();
  const { bounds } = layout;
  for (let cx = Math.floor(bounds.x0 * 2); cx < bounds.x1 * 2 - 2; cx += 6) {
    for (let cz = Math.floor(bounds.z0 * 2); cz < bounds.z1 * 2 - 2; cz += 6) {
      columns.add(`${cx},${cz}`);
    }
  }
  const lots = [
    ...layout.buildings.map((building) => buildingFootprint(registry, building)),
    ...(layout.vehicles ?? []).map((vehicle) => parkedOutline(registry, vehicle)),
  ];
  for (const rect of lots.map((lot) => grow(lot, LOT_REACH_M + 1))) {
    for (let cx = Math.floor(rect.x0 * 2); cx < rect.x1 * 2; cx++) {
      for (let cz = Math.floor(rect.z0 * 2); cz < rect.z1 * 2; cz++) {
        columns.add(`${cx},${cz}`);
      }
    }
  }
  return columns;
};

type Route = readonly (readonly [number, number])[];

const walkLeg = (
  body: ReturnType<typeof createPlayerBody>,
  [tx, tz]: Route[number],
  dt: number,
  advance: () => boolean,
) => {
  const axis = Math.floor(body.pos[0]) === tx ? 2 : 0;
  const target = (axis === 2 ? tz : tx) + 0.5;
  const sign = Math.sign(target - body.pos[axis]);
  body.vel[0] = 0;
  body.vel[2] = 0;
  let stalled = 0;
  while (sign * (target - body.pos[axis]) > 0.001) {
    const before = body.pos[axis];
    body.vel[axis] = sign * Math.min(2, Math.abs(target - before) / dt);
    if (!advance()) {
      return false;
    }
    stalled = body.pos[axis] === before ? stalled + 1 : 0;
    if (stalled > 20) {
      return false;
    }
  }
  return true;
};

/** A loaded walker has to make both routes through real terrain, not just a cross section of its height map. */
const crossingProbe = (
  registry: ReturnType<typeof startupContent>['registry'],
  seed: number,
  layout: SiteLayoutDef,
) => {
  const scale = makeScale(0.5);
  const terrain = terrainFor(new AuthoredSite(seed, registry, scale, layout), registry, scale, seed);
  const world = new CanonicalTerrain(new World(), terrain);
  const player = registry.player.get('player')!;
  const physics = physicsFor(scale, player);
  const solid = (x: number, y: number, z: number) => registry.blocks[world.getBlock(x, y, z)]!.solid;
  const liquid = (x: number, y: number, z: number) => registry.blocks[world.getBlock(x, y, z)]!.liquid;
  const dt = 1 / 20;
  return (route: Route, dry: boolean) => {
    const [x, z] = route[0]!;
    const body = createPlayerBody(scale, [x + 0.5, terrain.height(x, z) + 1, z + 0.5], player);
    if (bodyOverlapsTerrain(body, solid) || waterAtFeet(body, liquid)) {
      return false;
    }
    let approach = false;
    let immersed = false;
    let recovery = false;
    const observe = (water: ReturnType<typeof waterAtFeet>) => {
      if (!water) {
        return;
      }
      if (!deepWater(water.depth)) {
        approach = true;
        recovery ||= immersed;
      }
      immersed ||=
        approach &&
        Boolean(liquid(Math.floor(body.pos[0]), Math.floor(body.pos[1] + body.height), Math.floor(body.pos[2])));
    };
    const advance = () => {
      const water = waterAtFeet(body, liquid);
      if (water && dry) {
        return false;
      }
      observe(water);
      const support = water
        ? waterMotion(body, water, { swim: false, dt, eyeHeight: player.eye, blockSize: scale.blockSize })
        : {};
      stepBody(body, dt, solid, { ...physics, ...support });
      return true;
    };
    return (
      route.slice(1).every((point) => walkLeg(body, point, dt, advance)) &&
      !waterAtFeet(body, liquid) &&
      (dry || recovery)
    );
  };
};

const hasCrossing = (layout: SiteLayoutDef, walk: ReturnType<typeof crossingProbe>) =>
  (layout.water ?? []).some(({ polygon }) => {
    const xs = polygon.map(([x]) => x * 2);
    const zs = polygon.map(([, z]) => z * 2);
    const left = Math.floor(Math.min(...xs));
    const right = Math.ceil(Math.max(...xs));
    const top = Math.floor(Math.min(...zs));
    const bottom = Math.ceil(Math.max(...zs));
    const middle = Math.floor((top + bottom) / 2);
    const start = [left, middle] as const;
    const end = [right, middle] as const;
    return (
      walk([start, end], false) && [top, bottom].some((bank) => walk([start, [left, bank], [right, bank], end], true))
    );
  });

sweepGroup('Holdout relief', () => {
  it('offers a submerged crossing with a dry detour between the same banks somewhere in the sample', () => {
    const { registry, scenario } = holdout();
    expect(
      SEEDS.some((seed) => {
        const { layout } = composeLayout(seed, registry, scenario);
        return hasCrossing(layout, crossingProbe(registry, seed, layout));
      }),
    ).toBe(true);
  });

  it('starts the pursuit look with a stationary player in sight and the shambler walking into water', () => {
    const { registry } = startupContent();
    const layout = registry.layouts.get('water_pursuit')!;
    const scale = makeScale(0.5);
    const site = new AuthoredSite(1, registry, scale, layout);
    const terrain = terrainFor(site, registry, scale, 1);
    const world = new World();
    const solid = (x: number, y: number, z: number) => registry.blocks[world.getBlock(x, y, z)]!.solid;
    const session = createSession({
      registry,
      actorFigureFiles: stackActorFigureFiles(registry),
      world,
      scale,
      seed: 1,
      start: 43_200,
      spawn: site.spawn.pos.map((coord) => coord / scale.blockSize) as [number, number, number],
      isSolid: solid,
      isOpaque: solid,
      ready: () => true,
      controls: {
        active: () => true,
        intent: () => IDLE,
        yaw: () => site.spawn.yaw,
        pitch: () => 0,
        walking: () => false,
        descending: () => false,
      },
      audio: { play: () => undefined },
      notice: () => undefined,
      onRead: () => undefined,
    });
    const size = CHUNK * scale.blockSize;
    for (let cx = Math.floor(layout.bounds.x0 / size); cx < layout.bounds.x1 / size; cx++) {
      for (let cz = Math.floor(layout.bounds.z0 / size); cz < layout.bounds.z1 / size; cz++) {
        for (const chunk of terrain.generateColumn(cx, cz)) {
          world.addChunk(chunk);
        }
        session.onColumn(cx, cz, site);
      }
    }
    const [, actor] = [...session.actors.store.entries()][0]!;
    for (let frame = 0; frame < PHYSICS_RATE; frame++) {
      session.frame(1 / PHYSICS_RATE);
    }
    expect(actor.agent?.mode).toBe('chase');
    const wet = () => waterAtFeet(actor.body, (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.liquid);
    for (let frame = 0; frame < 15 * PHYSICS_RATE && !wet(); frame++) {
      session.frame(1 / PHYSICS_RATE);
    }
    expect(wet()).toBeDefined();
  });

  it('gives the debug approach a submerged crossing and a walkable dry detour', () => {
    const { registry } = startupContent();
    const layout = registry.layouts.get('water_crossing')!;
    const walk = crossingProbe(registry, 1, layout);
    const [x, , z] = layout.player.position.map((v) => Math.floor(v * 2)) as [number, number, number];
    const { polygon } = layout.water![0]!;
    const far = Math.floor(Math.min(...polygon.map(([, pz]) => pz)) * 2);
    const side = Math.floor(Math.min(...polygon.map(([px]) => px)) * 2);
    expect(
      walk(
        [
          [x, z],
          [x, far],
        ],
        false,
      ),
    ).toBe(true);
    expect(
      walk(
        [
          [x, z],
          [side, z],
          [side, far],
          [x, far],
        ],
        true,
      ),
    ).toBe(true);
  });

  it.each(SEEDS)('places every required ask once and reports no layout issue (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout, composition } = composeLayout(seed, registry, scenario);
    const places = scenario.asks.filter((ask) => ask.kind === 'place');
    const asked = scenario.asks.filter((ask) => ask.kind === 'compound');
    // A compound the seed did not draw is owed nothing; one without a chance is never left out.
    const plans = asked.filter(({ id }) => !composition.absent.includes(id));
    const always = asked.filter(({ chance }) => chance === undefined);
    expect(places.length).toBeGreaterThan(0);
    expect(always.length).toBeGreaterThan(0);
    expect(plans).toEqual(expect.arrayContaining(always));
    expect(composition.absent.every((id) => asked.some((ask) => ask.id === id))).toBe(true);

    const { buildings: origins, compounds } = composition;
    expect(origins).toHaveLength(layout.buildings.length);
    const placed = origins.flatMap((origin) => (origin.role === 'ask' ? [origin.ask] : []));
    expect(placed.sort()).toEqual(places.map(({ id }) => id).sort());
    expect(compounds.map(({ ask }) => ask).sort()).toEqual(plans.map(({ id }) => id).sort());

    const children = origins.flatMap((origin, index) =>
      origin.role === 'compound' ? [{ ...origin, building: layout.buildings[index]! }] : [],
    );
    expect(children).toHaveLength(plans.reduce((total, plan) => total + plan.children.length, 0));
    for (const plan of plans) {
      const { rect, turn } = compounds.find(({ ask }) => ask === plan.id)!;
      const [width, depth] = plan.size;
      expect([rect.x1 - rect.x0, rect.z1 - rect.z0], plan.id).toEqual(turn % 2 ? [depth, width] : plan.size);
      const members = children.filter(({ ask }) => ask === plan.id);
      expect(members.map(({ child }) => child).sort(), plan.id).toEqual(plan.children.map(({ id }) => id).sort());
      for (const { child, building } of members) {
        const { x0, z0, x1, z1 } = buildingFootprint(registry, building);
        const contained = x0 >= rect.x0 && z0 >= rect.z0 && x1 <= rect.x1 && z1 <= rect.z1;
        expect(contained, `${plan.id}/${child} stands inside the compound`).toBe(true);
      }
    }
    expect(authoredLayoutIssues(layout, registry)).toEqual([]);
  });

  it.each(SEEDS)('keeps the edge band and the ground around the home calm (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const { bounds, ground } = layout;
    const band = scenario.relief.edgeMetres;
    const calm: [number, number][] = [];
    for (let along = 0; along <= 1; along += 1 / 128) {
      for (const depth of [0, band / 2, band - 0.5]) {
        const x = bounds.x0 + (bounds.x1 - bounds.x0) * along;
        const z = bounds.z0 + (bounds.z1 - bounds.z0) * along;
        calm.push([x, bounds.z0 + depth], [x, bounds.z1 - depth], [bounds.x0 + depth, z], [bounds.x1 - depth, z]);
      }
    }
    const home = buildingFootprint(registry, layout.buildings[0]!);
    const around = grow(home, scenario.relief.aroundFixedMetres);
    for (let x = around.x0; x < around.x1; x += 2) {
      for (let z = around.z0; z < around.z1; z += 2) {
        calm.push([x, z]);
      }
    }
    expect(calm.filter(([x, z]) => profileHeight(layout, x, z) !== ground)).toEqual([]);
  });

  it.each(SEEDS)('keeps every open slope a walk, a block at most between neighbouring columns (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const ground = builtGround(registry, seed, layout);
    const natural = scenario.ground * 2;
    const open = openLand(registry, layout);
    const columns = walkColumns(registry, layout);
    const steep: string[] = [];
    for (const column of columns) {
      const [cx, cz] = column.split(',').map(Number) as [number, number];
      if (!open((cx + 0.5) / 2, (cz + 0.5) / 2)) {
        continue;
      }
      const here = ground.height(cx, cz, natural);
      const step = Math.max(...NEIGHBOURS.map(([dx, dz]) => Math.abs(ground.height(cx + dx, cz + dz, natural) - here)));
      if (step > 1) {
        steep.push(`column ${column} steps ${step} blocks`);
      }
    }
    expect(steep).toEqual([]);
  });

  it.each(SEEDS)('holds each body of water in a hollow, its rim at or above its level (seed %s)', (seed) => {
    const { registry, scenario } = holdout();
    const { layout } = composeLayout(seed, registry, scenario);
    const ground = builtGround(registry, seed, layout);
    const water = layout.water ?? [];
    expect(water.length).toBeGreaterThan(0);
    const walls: string[] = [];
    for (const [index, { polygon, level }] of water.entries()) {
      polygon.forEach((a, i) => {
        const b = polygon[(i + 1) % polygon.length]!;
        const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5);
        for (let step = 0; step < steps; step++) {
          const x = a[0] + ((b[0] - a[0]) * step) / steps;
          const z = a[1] + ((b[1] - a[1]) * step) / steps;
          const top = (ground.height(Math.floor(x * 2), Math.floor(z * 2), scenario.ground * 2) + 1) * 0.5;
          if (top < level) {
            walls.push(`water[${index}] at ${x},${z}: bank ${top} below level ${level}`);
          }
        }
      });
    }
    expect(walls).toEqual([]);
  });

  it('stands an overlook start on the built ground, clear of every reservation (seed 11)', () => {
    const { registry, scenario } = holdout();
    const seed = 11;
    const overlook = { ...scenario, start: { ...scenario.start, stand: 'overlook' as const } };
    const { layout, reservations } = composeLayout(seed, registry, overlook);
    const [x, y, z] = layout.player.position;
    expect(reservations.filter((rect) => inside(rect, x, z))).toEqual([]);
    const ground = builtGround(registry, seed, layout);
    expect(y).toBe((ground.height(Math.floor(x * 2), Math.floor(z * 2), scenario.ground * 2) + 1) * 0.5);
  });
});
