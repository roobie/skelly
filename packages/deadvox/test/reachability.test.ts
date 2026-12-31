import { checkReachability, checkStartReachability, type RecipeDef } from '@skelly/engine/content';
import { authoredLayoutIssues } from '@skelly/engine/internal/core/authoredLayout.ts';
import {
  buildCityPlan,
  cityGridOf,
  scenarioFitIssues,
  scenarioPlanIssues,
} from '@skelly/engine/internal/core/cityPlan.ts';
import { mapKitFitIssues, mapKitIssues } from '@skelly/engine/internal/core/mapKit.ts';
import { addVehicleToBounds, createWorldBounds } from '@skelly/engine/internal/core/reachability/bounds.ts';
import { extractVehicleSources } from '@skelly/engine/internal/core/reachability/vehicleSources.ts';
import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import type {
  CityScenarioDef,
  MapAssemblyDef,
  MapPieceDef,
  SiteLayoutDef,
} from '@skelly/engine/internal/core/schema.ts';
import { compileAssembly } from '@skelly/engine/internal/core/templates.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { parkedRoom } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { modelMassKg } from '@skelly/thing-core/mass';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_MATERIAL, fixtureBreach, fixtureEconomy, fixtureLootContext } from './economyFixtures.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import { defaultStartOf } from './fixtures/scenario.ts';
import { sweepGroup } from './sweeps.ts';

const baseline = baseRegistry();
const mutableSections = [
  'items',
  'furniture',
  'itemEconomy',
  'loot',
  'actors',
  'templates',
  'recipes',
  'layouts',
  'scenarios',
  'vehicleMounts',
  'vehicleStates',
] as const;
const fresh = () => ({
  ...baseline,
  ...Object.fromEntries(
    mutableSections.map((section) => [
      section,
      new Map([...baseline[section]].map(([id, definition]) => [id, structuredClone(definition)])),
    ]),
  ),
});

const knowledgeFixture = (
  definitions: { id: string; skills: RecipeDef['skills']; skillUnlock?: RecipeDef['skillUnlock'] }[],
) => {
  const registry = fresh();
  registry.recipes.clear();
  for (const definition of definitions) {
    const item = `${definition.id}_result`;
    registry.items.set(item, {
      id: item,
      workInProgress: false,
      name: item,
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    registry.recipes.set(definition.id, {
      ...definition,
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item, count: 1 },
      timeGameMinutes: gameMinutes(1),
      components: [],
      qualities: {},
    });
  }
  return registry;
};

const noWorldSources = { mode: 'any-alternative' as const, siteIds: [] as readonly string[] };
const anyMode = { mode: 'any-alternative' as const };
const defaultKnownRecipes = (registry: ReturnType<typeof fresh>) =>
  new Set([...registry.starts.values()].flatMap((start) => start.recipes));

const requiredQualitiesOf = (
  reqs: readonly (
    | { readonly kind: string; readonly quality?: string; readonly level?: number }
    | Record<string, unknown>
  )[],
): Record<string, number> => {
  const qualities: Record<string, number> = {};
  for (const req of reqs) {
    if ('kind' in req && req.kind === 'quality' && typeof req.quality === 'string' && typeof req.level === 'number') {
      qualities[req.quality] = Math.max(qualities[req.quality] ?? 0, req.level);
    }
  }
  return qualities;
};

describe('static reachability', () => {
  /** Picks a vehicle blueprint with at least two distinct serviceable (removable) fittings. */
  const serviceableBlueprint = () => {
    for (const blueprint of baseline.vehicleBlueprints.values()) {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: blueprint.id }, 1);
      const removeOps = extractVehicleSources(baseline, bounds).operations.filter((op) => op.kind === 'partRemove');
      const removable = blueprint.fittings.filter(
        (fitting, at, all) =>
          removeOps.some((op) => op.id.endsWith(`:${fitting.id}`)) &&
          !blueprint.fittings.some((other) => other.supportedBy.includes(fitting.id)) &&
          all.findIndex(({ part }) => part === fitting.part) === at,
      );
      if (removable.length >= 2) {
        const keptOp = removeOps.find((op) => op.id.endsWith(`:${removable[0]!.id}`))!;
        return { blueprint, kept: removable[0]!, gone: removable[1]!, qualities: requiredQualitiesOf(keptOp.requires) };
      }
    }
    throw new Error('Expected at least one vehicle blueprint with two removable root fittings');
  };

  it('takes a serviceable part fitted to a placed vehicle as a source, and not one the vehicle lacks', () => {
    const registry = knowledgeFixture([{ id: 'fixture_from_vehicle', skills: {} }]);
    const { blueprint, kept, gone, qualities } = serviceableBlueprint();
    registry.items.set('fixture_service_tool', {
      id: 'fixture_service_tool',
      workInProgress: false,
      name: 'Fixture service tool',
      category: 'tool',
      weight: 1,
      size: [1, 1],
      tool: { qualities },
    });
    const removed = blueprint.fittings.filter(({ part }) => part === gone.part).map(({ id }) => id);
    const home = structuredClone(baseline.layouts.values().next().value!);
    const layout: SiteLayoutDef = {
      ...home,
      demo: false,
      bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
      ground: 0,
      terrain: [],
      buildings: [],
      actors: [],
      woodlands: [],
      tracks: [],
      player: { position: [0.5, 0.5, 0.5], bearing: 0 },
      vehicles: [
        { blueprint: blueprint.id, placementKey: 'fixture.parked', position: [12, 0.5, 12], facing: 'n', removed },
      ],
    };
    registry.layouts.clear();
    registry.layouts.set(layout.id, layout);
    expect(authoredLayoutIssues(layout, registry)).toEqual([]);
    expect(vehicleContentIssues(registry)).toEqual([]);
    const { toolReachable } = checkReachability(registry, {
      mode: 'any-alternative',
      siteIds: [layout.id],
      itemIds: new Set(['fixture_service_tool']),
      startingKnownRecipes: new Set(),
    });
    expect(toolReachable.has(kept.part)).toBe(true);
    expect(toolReachable.has(gone.part)).toBe(false);
  });

  const wreckStateGroups = (
    sparePart: string,
    topPart: string,
    mayBeGone: 'alone' | 'together' | undefined,
    pair: string | undefined,
  ) => {
    const groups: NonNullable<ReturnType<typeof baseline.vehicleStates.get>>['groups'] = {
      [sparePart]: { gone: 0.5 },
    };
    if (mayBeGone === 'alone') {
      groups[topPart] = { gone: 0.5 };
    } else if (pair) {
      groups[pair] = { gone: 0.5, together: true };
    }
    return groups;
  };

  /**
   * What a site finds when a building it places parks a car of the test's own: a part resting on another, a part apart
   * from them and a spare the test's state must take, all of them worked. The one on top is then made unworkable, by no
   * work taking it off or by lifting gear, and the state may take it, alone or as one with what it rests on.
   */
  const foundOnWreck = (over: {
    unworked: 'fixed' | 'lifted';
    mayBeGone?: 'alone' | 'together';
    /** Has a site of `registry` place `fixture_parking`, and returns that site's id. A layout's building, unless given. */
    stands?: (registry: ReturnType<typeof knowledgeFixture>) => string;
  }) => {
    const registry = knowledgeFixture([]);
    const car = structuredClone(baseline.vehicleBlueprints.get('hatchback')!);
    // Each part is the test's own, of a kind no other is, and takes a place, a model and a service from a wheel.
    const places = car.fittings.filter(
      (fitting) => fitting.service && baseline.items.get(fitting.part)!.vehicle!.capabilities.includes('wheel'),
    );
    const { service } = places[0]!;
    const wheelItem = baseline.items.get(places[0]!.part)!;
    registry.items.set('fixture_service_tool', {
      id: 'fixture_service_tool',
      workInProgress: false,
      name: 'Fixture service tool',
      category: 'tool',
      weight: 1,
      size: [1, 1],
      tool: { qualities: service?.qualities ?? {} },
    });
    const {
      service: _noPartSvc,
      addon: _noAddon,
      opening: _noOpen,
      tyre: _noTyre,
      tyreVoice: _noTyreVoice,
      mount: _noMount,
      group: _noGroup,
      ...vehBase
    } = wheelItem.vehicle!;
    const own = (
      at: number,
      part: string,
      capability: 'seat' | 'stabiliser' | 'light' | 'entry',
      opts?: { readonly group?: string | undefined; readonly sites?: Readonly<Record<string, string>> | undefined },
    ) => {
      const mountId = `fixture_wreck_mount_${capability}`;
      registry.vehicleMounts.set(mountId, { id: mountId, name: mountId, capability });
      registry.items.set(part, {
        ...wheelItem,
        id: part,
        vehicle: {
          ...vehBase,
          mount: mountId,
          capabilities: [capability],
          ...(opts?.group === undefined ? {} : { group: opts.group }),
          ...(opts?.sites === undefined ? {} : { sites: opts.sites }),
        },
      });
      const { stowed: _kit, spin: _noSpin, site: _noSite, ...place } = places[at]!;
      return { ...place, part, service: { ...service!, mount: mountId }, supportedBy: [] as string[] };
    };
    const pair = over.mayBeGone === 'together' ? 'fixture_pair' : undefined;
    const apart = own(0, 'fixture_apart', 'light');
    const under = own(1, 'fixture_under', 'seat', {
      group: pair,
      sites: { topSite: 'Fixture top site' },
    });
    const topGroup = pair ?? (over.mayBeGone === 'alone' ? 'fixture_top' : undefined);
    const { service: onTop, ...top } = own(2, 'fixture_top', 'stabiliser', { group: topGroup });
    const spare = own(3, 'fixture_spare', 'entry', { group: 'fixture_spare' });
    const stacked = {
      ...top,
      supportedBy: [under.id],
      ...(over.unworked === 'fixed' ? {} : { service: onTop, site: { provider: under.part, key: 'topSite' } }),
    };
    // A blueprint of its own, so the cars the content parks stay whole and none of them holds the test's parts.
    const wreck = { ...car, id: 'fixture_car', fittings: [apart, under, stacked, spare] };
    registry.vehicleBlueprints = new Map(registry.vehicleBlueprints).set(wreck.id, wreck);
    const kind = baseline.vehiclePartKinds.values().next().value!;
    const handKilograms = modelMassKg({ parts: registry.models.get(wheelItem.model!)!.parts! }) / 2;
    registry.vehiclePartKinds = new Map(
      over.unworked === 'lifted' ? [[kind.id, { ...kind, capability: 'stabiliser', handKilograms }]] : [],
    );
    const shape = baseline.vehicleStates.values().next().value!;
    const groups = wreckStateGroups(spare.part, top.part, over.mayBeGone, pair);
    const state = { ...shape, id: 'fixture_state', groups, mustTake: [spare.part] };
    registry.vehicleStates = new Map(registry.vehicleStates).set(state.id, state);
    // A template of exactly the car's room, parked nose east: that way round it is narrow enough for a street's lane.
    const [width, height, depth] = parkedRoom(registry, { blueprint: wreck.id, facing: 'e' }, 0.5).size;
    registry.templates.set('fixture_parking', {
      id: 'fixture_parking',
      lootContext: fixtureLootContext(),
      size: [width, height, depth],
      palette: { V: { vehicle: { blueprint: wreck.id, facing: 'e', state: state.id } } },
      layers: Array.from({ length: height }, () => Array.from({ length: depth }, () => 'V'.repeat(width))),
    });
    const site = (over.stands ?? inALayout)(registry);
    const vehicleIssues = vehicleContentIssues(registry).filter(({ id }) => id.startsWith('fixture_'));
    const layoutIssues = over.stands ? [] : authoredLayoutIssues(registry.layouts.get(site)!, registry);
    const { toolReachable } = checkReachability(registry, {
      mode: 'any-alternative',
      siteIds: [site],
      itemIds: new Set(['fixture_service_tool']),
      startingKnownRecipes: new Set(),
    });
    return { toolReachable, apart: apart.part, under: under.part, top: top.part, vehicleIssues, layoutIssues };
  };

  const inALayout = (registry: ReturnType<typeof knowledgeFixture>): string => {
    const parking = registry.templates.get('fixture_parking')!;
    const [width, height, depth] = parking.size;
    const floorBlock = baseline.blocks.find((block) => block.solid)!.id;
    registry.templates.set('fixture_parking_layout', {
      ...parking,
      id: 'fixture_parking_layout',
      size: [width, height + 1, depth],
      palette: { F: floorBlock, ...parking.palette },
      layers: [Array.from({ length: depth }, () => 'F'.repeat(width)), ...parking.layers],
    });
    const home = structuredClone(baseline.layouts.values().next().value!);
    const layout: SiteLayoutDef = {
      ...home,
      demo: false,
      bounds: { x0: 0, z0: 0, x1: 32, z1: 32 },
      ground: 0,
      terrain: [],
      actors: [],
      woodlands: [],
      tracks: [],
      player: { position: [0.5, 0.5, 0.5], bearing: 0 },
      vehicles: [],
      buildings: [{ template: 'fixture_parking_layout', position: [4, 0, 4], rotation: 0 }],
    };
    registry.layouts.clear();
    registry.layouts.set(layout.id, layout);
    return layout.id;
  };

  type City = CityScenarioDef['city'];

  /** The content's own city with what `dressed` names in place of its own, as content admits it. */
  const inACity =
    (dressed: (city: City, registry: ReturnType<typeof knowledgeFixture>) => Partial<City>) =>
    (registry: ReturnType<typeof knowledgeFixture>): string => {
      const own = [...baseline.scenarios.values()].find((candidate) => candidate.kind === 'assembledCity')!;
      const scenario = { ...own, city: { ...own.city, ...dressed(own.city, registry) } };
      registry.layouts.clear();
      registry.scenarios.set(scenario.id, scenario);
      const issues = [...scenarioPlanIssues(registry, scenario), ...scenarioFitIssues(registry, scenario)];
      if (issues.length > 0) {
        throw new Error(JSON.stringify(issues));
      }
      return scenario.id;
    };

  /** A car's mark and the room it takes. */
  type Mark = Pick<MapPieceDef, 'size' | 'palette'>;

  /**
   * Pieces of `mark`'s room, for two slots and the seam that joins them, their ports sealed; `alone` leaves the first
   * without a port. The one `parksIn` names holds the car, the others are bare walls.
   */
  const parkingPieces = (
    registry: ReturnType<typeof knowledgeFixture>,
    parksIn: 'slot' | 'seam' | 'alone',
    { size, palette }: Mark,
  ): void => {
    const [width, height, depth] = size;
    const layer = (char: string) => Array.from({ length: depth }, () => char.repeat(width));
    const port = (id: string, facing: 'e' | 'w') => {
      const x = facing === 'e' ? width : 0;
      return {
        id,
        type: 'fixture_door',
        at: [x, 0, 0] as [number, number, number],
        facing,
        traversal: 'sealed' as const,
        aperture: [1, 1] as [number, number],
        clearance: {
          min: [facing === 'e' ? width - 1 : 0, 0, 0] as [number, number, number],
          size: [1, 1, 1] as [number, number, number],
        },
        standing: [0, 0, 0] as [number, number, number],
      };
    };
    const piece = (id: string, parks: boolean, ports: ReturnType<typeof port>[]) => ({
      id,
      lootContext: fixtureLootContext(),
      size,
      style: 'fixture_style',
      palette: parks ? palette : { '#': { role: 'shell' as const, material: 'wall' } },
      layers: Array.from({ length: height }, () => layer(parks ? 'V' : '#')),
      ownership: { layers: Array.from({ length: height }, () => layer('S')) },
      anchors: {},
      ports,
    });
    registry.mapStyles = new Map(registry.mapStyles).set('fixture_style', {
      id: 'fixture_style',
      bindings: { wall: { role: 'shell', block: 'planks' } },
    });
    registry.mapPieces = new Map(registry.mapPieces)
      .set('fixture_west', piece('fixture_west', parksIn !== 'seam', parksIn === 'alone' ? [] : [port('door', 'e')]))
      .set('fixture_east', piece('fixture_east', false, [port('door', 'w')]))
      .set('fixture_seam', piece('fixture_seam', parksIn === 'seam', [port('a', 'w'), port('b', 'e')]));
  };

  /**
   * An assembly of `parkingPieces`, one of which parks the car: three in a row, after `host`'s own if one is given, or
   * the car's piece by itself.
   */
  const parkingRun = (
    registry: ReturnType<typeof knowledgeFixture>,
    parksIn: 'slot' | 'seam' | 'alone',
    { mark, host }: { mark: Mark; host: MapAssemblyDef | undefined },
  ): MapAssemblyDef => {
    parkingPieces(registry, parksIn, mark);
    const [width, height, depth] = mark.size;
    const slot = (id: string, x: number) => ({
      id: `fixture_slot_${id}`,
      at: [x, 0, 0] as [number, number, number],
      size: mark.size,
      turn: 0 as const,
      choices: [{ ref: { kind: 'piece' as const, id: `fixture_${id}` }, weight: 1 }],
    });
    const alone = parksIn === 'alone';
    const at = host?.size[0] ?? 0;
    const join = {
      id: 'fixture_join',
      a: { slot: 'fixture_slot_west', port: 'door' },
      b: { slot: 'fixture_slot_east', port: 'door' },
      seam: {
        piece: 'fixture_seam',
        at: [at + width, 0, 0] as [number, number, number],
        turn: 0 as const,
        a: 'a',
        b: 'b',
      },
    };
    const run: MapAssemblyDef = {
      ...host,
      id: 'fixture_run',
      lootContext: host?.lootContext ?? fixtureLootContext(),
      size: [at + (alone ? 1 : 3) * width, Math.max(host?.size[1] ?? 0, height), Math.max(host?.size[2] ?? 0, depth)],
      slots: [...(host?.slots ?? []), slot('west', at), ...(alone ? [] : [slot('east', at + 2 * width)])],
      joins: [...(host?.joins ?? []), ...(alone ? [] : [join])],
      anchors: host?.anchors ?? {},
      ports: host?.ports ?? [],
    };
    registry.mapAssemblies = new Map(registry.mapAssemblies).set(run.id, run);
    compileAssembly(registry, run, { seed: 1, siteId: 'fixture' });
    return run;
  };

  /**
   * The test's car in a kit the world could build, not only one the reachability walk can read. That car is stripped to
   * a few parts and so is no whole vehicle: the kit is proven with the content's car in its mark first.
   */
  const assemblyParking = (
    registry: ReturnType<typeof knowledgeFixture>,
    parksIn: 'slot' | 'seam' | 'alone',
    host?: MapAssemblyDef,
  ): MapAssemblyDef => {
    const whole = { blueprint: 'hatchback', facing: 'e' } as const;
    const { size } = parkedRoom(registry, whole, 0.5);
    const run = parkingRun(registry, parksIn, { mark: { size, palette: { V: { vehicle: whole } } }, host });
    // The checks compile every assembly of a kit, and the content's own are proven elsewhere.
    const kit = { ...registry, mapAssemblies: new Map([[run.id, run]]) };
    const issues = [...mapKitIssues(kit), ...mapKitFitIssues(kit)].filter(({ id }) => id.startsWith('fixture_'));
    if (issues.length > 0) {
      throw new Error(JSON.stringify(issues));
    }
    const wreck = registry.templates.get('fixture_parking')!;
    return parkingRun(registry, parksIn, { mark: wreck as Mark, host });
  };

  // Each role's room is taken from the assembly that stands in it, so the city admits the dressing at any size of car.
  const lined = (parksIn: 'slot' | 'seam') =>
    inACity(({ perimeter }, registry) => {
      const { id, size } = assemblyParking(registry, parksIn);
      return { perimeter: { ...perimeter!, lining: { assembly: id, pitch: size[0] } } };
    });
  // A gate is no wider than its street, so the car's piece stands alone in it.
  const gated = inACity(({ perimeter }, registry) => ({
    perimeter: { ...perimeter!, gate: { assembly: assemblyParking(registry, 'alone').id } },
  }));
  // The content's own underground, its mouth and its port, with the fixture's pieces beside what it is made of.
  const buried = (parksIn: 'slot' | 'seam') =>
    inACity(({ underground }, registry) => {
      const [below, ...rest] = underground!;
      const { id } = assemblyParking(registry, parksIn, registry.mapAssemblies.get(below!.assembly)!);
      return { underground: [{ ...below!, assembly: id }, ...rest] };
    });

  // A street takes no quota, so a row of no weight is never drawn however many of it a pool asks for.
  it("finds nothing of a wreck that only a street pool's row of no weight stands in", () => {
    const stands = inACity((_city, registry) => {
      registry.templates.set('fixture_bare', {
        ...registry.templates.get('fixture_parking')!,
        id: 'fixture_bare',
        palette: { V: 'air' },
      });
      registry.mapPools = new Map(registry.mapPools).set('fixture_cars', {
        id: 'fixture_cars',
        choices: [
          { ref: { kind: 'template', id: 'fixture_bare' }, weight: 1 },
          { ref: { kind: 'template', id: 'fixture_parking' }, weight: 0, atLeast: 1 },
        ],
      });
      return { streetProps: ['fixture_cars'] };
    });
    expect(foundOnWreck({ unworked: 'fixed', stands }).toolReachable.has('fixture_apart')).toBe(false);
  });

  const cityRoles: [role: string, stands: ReturnType<typeof inACity>][] = [
    ['a street prop', inACity(() => ({ streetProps: ['fixture_parking'] }))],
    [
      "a street prop's pool",
      inACity((_city, registry) => {
        registry.mapPools = new Map(registry.mapPools).set('fixture_cars', {
          id: 'fixture_cars',
          choices: [{ ref: { kind: 'template', id: 'fixture_parking' }, weight: 1 }],
        });
        return { streetProps: ['fixture_cars'] };
      }),
    ],
    ['a perimeter lining', lined('slot')],
    ["a perimeter lining's seam", lined('seam')],
    ['a perimeter gate', gated],
    ['an underground assembly', buried('slot')],
    ["an underground assembly's seam", buried('seam')],
  ];
  it.each(cityRoles)('finds a part of a wreck that stands only in %s', (_role, stands) => {
    expect(foundOnWreck({ unworked: 'fixed', stands }).toolReachable.has('fixture_apart')).toBe(true);
  });

  // Planning refuses what only the placed city shows, such as something underground running into a building.
  sweepGroup('cities that hold a wreck', () => {
    it.each(cityRoles)('are planned with one in %s', (_role, stands) => {
      const planned = (registry: ReturnType<typeof knowledgeFixture>): string => {
        const id = stands(registry);
        const scenario = registry.scenarios.get(id) as CityScenarioDef;
        const grid = cityGridOf(registry, scenario.city);
        const start = defaultStartOf(registry, scenario);
        expect(() => buildCityPlan({ seed: 1, registry, floor: 64, grid, scenario, start })).not.toThrow();
        return id;
      };
      foundOnWreck({ unworked: 'fixed', stands: planned });
      expect.assertions(1);
    });
  });

  it('finds a part of a wreck a building parks, and not one no work takes off or what that rests on', () => {
    const { toolReachable, apart, under, top, vehicleIssues, layoutIssues } = foundOnWreck({ unworked: 'fixed' });
    expect(vehicleIssues).toEqual([]);
    expect(layoutIssues).toEqual([]);
    expect(toolReachable.has(apart)).toBe(true);
    expect(toolReachable.has(top)).toBe(false);
    expect(toolReachable.has(under)).toBe(false);
  });

  it('holds nothing down under a part no work takes off that the state may have taken', () => {
    const { toolReachable, under, top, vehicleIssues, layoutIssues } = foundOnWreck({
      unworked: 'fixed',
      mayBeGone: 'alone',
    });
    expect(vehicleIssues).toEqual([]);
    expect(layoutIssues).toEqual([]);
    expect(toolReachable.has(under)).toBe(true);
    expect(toolReachable.has(top)).toBe(false);
  });

  it('holds a part down under one no work takes off that is gone only when it is', () => {
    const { toolReachable, apart, under, vehicleIssues, layoutIssues } = foundOnWreck({
      unworked: 'fixed',
      mayBeGone: 'together',
    });
    expect(vehicleIssues).toEqual([]);
    expect(layoutIssues).toEqual([]);
    expect(toolReachable.has(apart)).toBe(true);
    expect(toolReachable.has(under)).toBe(false);
  });

  it('gets no part that takes lifting gear to move, nor what that part rests on', () => {
    const { toolReachable, apart, under, top, vehicleIssues, layoutIssues } = foundOnWreck({ unworked: 'lifted' });
    expect(vehicleIssues).toEqual([]);
    expect(layoutIssues).toEqual([]);
    expect(toolReachable.has(apart)).toBe(true);
    expect(toolReachable.has(top)).toBe(false);
    expect(toolReachable.has(under)).toBe(false);
  });

  /** A composed site whose one ask stands a building and parks a vehicle without one of its parts. */
  const carSite = () => {
    const registry = knowledgeFixture([]);
    const { blueprint, kept, gone, qualities } = serviceableBlueprint();
    registry.items.set('fixture_service_tool', {
      id: 'fixture_service_tool',
      workInProgress: false,
      name: 'Fixture service tool',
      category: 'tool',
      weight: 1,
      size: [1, 1],
      tool: { qualities },
    });
    const template = [...baseline.templates.values()].find((candidate) =>
      Object.values(candidate.palette).some((entry) => typeof entry === 'object' && 'furniture' in entry),
    )!;
    const scenario = [...baseline.scenarios.values()].find((candidate) => candidate.kind === 'composedSite')!;
    const removed = blueprint.fittings.filter(({ part }) => part === gone.part).map(({ id }) => id);
    registry.layouts.clear();
    registry.scenarios.set(scenario.id, {
      ...structuredClone(scenario),
      asks: [
        {
          kind: 'place',
          id: 'fixture_yard',
          template: template.id,
          supplies: [],
          vehicles: [{ blueprint: blueprint.id, placementKey: 'fixture.parked', at: [0, 0], facing: 'n', removed }],
        },
      ],
    });
    const { toolReachable } = checkReachability(registry, {
      mode: 'any-alternative',
      siteIds: [scenario.id],
      itemIds: new Set(['fixture_service_tool']),
      startingKnownRecipes: new Set(),
    });
    return { toolReachable, kept: kept.part, gone: gone.part };
  };

  it("takes the serviceable parts fitted to a vehicle a scenario's ask parks, and not one it lacks", () => {
    const { toolReachable, kept, gone } = carSite();
    expect(toolReachable.has(kept)).toBe(true);
    expect(toolReachable.has(gone)).toBe(false);
  });

  it('keeps a start recipe and kit root out of another start in the same stack', () => {
    const registry = knowledgeFixture([{ id: 'fixture_recipe', skills: {} }]);
    registry.items.set('fixture_stock', { ...registry.items.get('fixture_recipe_result')!, id: 'fixture_stock' });
    registry.recipes.get('fixture_recipe')!.components = [[{ item: 'fixture_stock', count: 1 }]];
    const supplied: StartDef = {
      id: 'fixture_supplied_start',
      reentry: fixtureReentry(),
      abilities: [],
      pools: [],
      site: 'city',
      wounds: [],
      skills: {},
      recipes: ['fixture_recipe'],
      kit: [{ id: 'stock', item: 'fixture_stock', destination: { kind: 'hand', role: 'dominant' } }],
    };
    const empty: StartDef = { ...supplied, id: 'fixture_empty_start', kit: [], recipes: [] };
    registry.starts = new Map([supplied, empty].map((row) => [row.id, row]));
    expect(checkStartReachability(registry, supplied, noWorldSources).toolReachable.has('fixture_recipe_result')).toBe(
      true,
    );
    const missing = checkStartReachability(registry, empty, noWorldSources);
    expect(missing.toolReachable.has('fixture_recipe_result')).toBe(false);
    expect(missing.issues.map(({ path }) => path)).toEqual(['.knowledge', '.components[0][0].item']);
  });

  it('scopes diagnosed recipes and their craftable results to the supplied recipe set', () => {
    const registry = knowledgeFixture([
      { id: 'fixture_scoped', skills: {} },
      { id: 'fixture_outside', skills: {} },
    ]);
    for (const id of ['fixture_scoped_stock', 'fixture_outside_stock']) {
      registry.items.set(id, { ...registry.items.get('fixture_scoped_result')!, id });
    }
    registry.recipes.get('fixture_scoped')!.components = [[{ item: 'fixture_scoped_stock', count: 1 }]];
    registry.recipes.get('fixture_outside')!.components = [[{ item: 'fixture_outside_stock', count: 1 }]];
    const start: StartDef = {
      id: 'fixture_scoped_start',
      reentry: fixtureReentry(),
      abilities: [],
      pools: [],
      site: 'city',
      wounds: [],
      skills: {},
      recipes: ['fixture_scoped'],
      kit: [
        { id: 'scoped', item: 'fixture_scoped_stock', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'outside', item: 'fixture_outside_stock', destination: { kind: 'hand', role: 'dominant' } },
      ],
    };
    const scoped = checkStartReachability(registry, start, {
      ...noWorldSources,
      recipeIds: new Set(['fixture_scoped']),
    });
    expect(scoped.issues).toEqual([]);
    expect(scoped.toolReachable.has('fixture_scoped_result')).toBe(true);
    expect(scoped.toolReachable.has('fixture_outside_result')).toBe(false);
    expect(checkStartReachability(registry, start, noWorldSources).issues.map(({ path }) => path)).toEqual([
      '.knowledge',
    ]);
  });

  it('counts a start home showcase layout and its showroom stock as that start’s sources', () => {
    const registry = fresh();
    registry.recipes.clear();
    for (const id of ['fixture_home_stock', 'fixture_home_result']) {
      registry.items.set(id, {
        id,
        workInProgress: false,
        name: id,
        category: 'material',
        weight: 1,
        size: [1, 1],
      });
    }
    registry.recipes.set('fixture_home_recipe', {
      id: 'fixture_home_recipe',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fixture_home_result', count: 1 },
      timeGameMinutes: gameMinutes(1),
      components: [[{ item: 'fixture_home_stock', count: 1 }]],
      qualities: {},
      skills: {},
    });
    const home = structuredClone([...registry.layouts.values()].find((layout) => layout.demo && layout.showroom)!);
    home.id = 'fixture_home_site';
    home.buildings = [];
    home.actors = [];
    home.showroom = {
      ...home.showroom!,
      slots: [{ furniture: 'crate', items: [{ item: 'fixture_home_stock', count: 1, placement: 'surface' }] }],
    };
    registry.layouts.set(home.id, home);
    const start: StartDef = {
      id: 'fixture_home_start',
      reentry: fixtureReentry(),
      abilities: [],
      pools: [],
      site: home.id,
      wounds: [],
      skills: {},
      recipes: ['fixture_home_recipe'],
      kit: [],
    };
    const reachable = checkStartReachability(registry, start, { mode: 'any-alternative', siteIds: [home.id] });
    expect(reachable.issues).toEqual([]);
    expect(reachable.toolReachable.has('fixture_home_result')).toBe(true);
    const away = checkStartReachability(
      registry,
      { ...start, id: 'fixture_away_start', site: 'city', recipes: [] },
      noWorldSources,
    );
    expect(away.issues.map(({ path }) => path)).toEqual(['.knowledge', '.components[0][0].item']);
  });

  it('uses the selected start skill provider as a recipe-unlock root', () => {
    const registry = knowledgeFixture([
      { id: 'fixture_unlock', skills: { crafting: 1 }, skillUnlock: { skill: 'crafting', level: 1 } },
    ]);
    registry.skills = new Map([
      [
        'fixtureProvider',
        { id: 'fixtureProvider', name: 'Fixture skill', capability: 'crafting', training: { craftingTierOffset: 2 } },
      ],
    ]);
    const start: StartDef = {
      id: 'fixture_trained_start',
      reentry: fixtureReentry(),
      abilities: [],
      pools: [],
      site: 'city',
      kit: [],
      wounds: [],
      recipes: [],
      skills: { fixtureProvider: 1 },
    };
    expect(checkStartReachability(registry, start, noWorldSources).toolReachable.has('fixture_unlock_result')).toBe(
      true,
    );
    start.skills = {};
    expect(checkStartReachability(registry, start, noWorldSources).toolReachable.has('fixture_unlock_result')).toBe(
      false,
    );
  });

  it('does not treat an authored skill level as an unbounded practice source', () => {
    const registry = knowledgeFixture([
      { id: 'fixture_high_unlock', skills: {}, skillUnlock: { skill: 'crafting', level: 2 } },
      { id: 'fixture_high_practice', skills: { crafting: 2 } },
    ]);
    registry.skills = new Map([
      [
        'fixtureProvider',
        { id: 'fixtureProvider', name: 'Fixture skill', capability: 'crafting', training: { craftingTierOffset: 2 } },
      ],
    ]);
    const start: StartDef = {
      id: 'fixture_start',
      reentry: fixtureReentry(),
      abilities: [],
      pools: [],
      site: 'city',
      kit: [],
      wounds: [],
      recipes: ['fixture_high_practice'],
      skills: { fixtureProvider: 1 },
    };
    const result = checkStartReachability(registry, start, noWorldSources);
    expect(result.toolReachable.has('fixture_high_unlock_result')).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_high_unlock', path: '.skillUnlock' }),
    );
    expect(result.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_high_practice', path: '.skills.crafting' }),
    );
    registry.recipes.get('fixture_high_practice')!.skills.crafting = 1;
    expect(
      checkStartReachability(registry, start, noWorldSources).toolReachable.has('fixture_high_unlock_result'),
    ).toBe(true);
  });

  it('keeps whole-game reachability when its scope names every playable site', () => {
    const siteIds = [
      ...[...baseline.layouts.values()].filter((layout) => !layout.demo).map((layout) => layout.id),
      ...baseline.scenarios.keys(),
    ];
    expect(checkReachability(baseline, { mode: 'any-alternative', siteIds })).toEqual(
      checkReachability(baseline, anyMode),
    );
  });

  it('excludes an authored non-loot type without excluding an ordinary unreachable type', () => {
    const registry = fresh();
    const fixture = { ...registry.items.values().next().value!, id: 'fixture_not_loot' };
    registry.items.set(fixture.id, fixture);
    const row = { id: fixture.id, ...fixtureEconomy() };
    registry.itemEconomy.set(fixture.id, { ...row, notLoot: true });
    expect(checkReachability(registry, anyMode).unreachable).not.toContain(fixture.id);
    registry.itemEconomy.set(fixture.id, { ...row, notLoot: false });
    expect(checkReachability(registry, anyMode).unreachable).toContain(fixture.id);
  });

  it('hard-checks workstation placement and lets its quality ground the recipe', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.recipes.set('fixture_recipe', {
      id: 'fixture_recipe',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'wooden_plank', count: 1 },
      timeGameMinutes: gameMinutes(1),
      components: [[{ item: 'stick', count: 1 }]],
      qualities: Object.fromEntries([['fixture_sawing', 1]]),
      skills: { crafting: 0 },
      workstation: 'fixture_station',
    });
    const unplaced = checkReachability(registry, {
      mode: 'any-alternative',
      startingKnownRecipes: new Set(['fixture_recipe']),
    });
    expect(unplaced.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'fixture_recipe',
        path: '.qualities.fixture_sawing',
        code: 'quality-unavailable',
      }),
    );
    expect(unplaced.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'fixture_recipe',
        path: '.workstation',
        code: 'station-unavailable',
      }),
    );

    registry.furniture.get('crate')!.workstation = {
      id: 'fixture_station',
      qualities: Object.fromEntries([['fixture_sawing', 1]]),
      workFactorBonus: 0.2,
    };
    const placed = checkReachability(registry, {
      mode: 'any-alternative',
      startingKnownRecipes: new Set(['fixture_recipe']),
    });
    expect(placed.issues).toEqual([]);
    expect(placed.workstations).toContain('fixture_station');
    expect(placed.toolReachable.has('wooden_plank')).toBe(true);
  });

  it('rejects a component cycle with no loot-seeded source', () => {
    const registry = fresh();
    registry.recipes.clear();
    for (const id of ['fixture_cycle_a', 'fixture_cycle_b']) {
      registry.items.set(id, {
        id,
        workInProgress: false,
        name: id,
        category: 'material',
        weight: 1,
        size: [1, 1],
      });
    }
    for (const [id, result, input] of [
      ['fixture_cycle_a_recipe', 'fixture_cycle_a', 'fixture_cycle_b'],
      ['fixture_cycle_b_recipe', 'fixture_cycle_b', 'fixture_cycle_a'],
    ] as const) {
      registry.recipes.set(id, {
        id,
        category: 'fixture_category',
        tags: [],
        searchTerms: [],
        result: { item: result, count: 1 },
        timeGameMinutes: gameMinutes(1),
        components: [[{ item: input, count: 1 }]],
        qualities: {},
        skills: {},
      });
    }

    const result = checkReachability(registry, {
      mode: 'any-alternative',
      startingKnownRecipes: new Set(registry.recipes.keys()),
    });

    expect(result.found.has('fixture_cycle_a')).toBe(false);
    expect(result.found.has('fixture_cycle_b')).toBe(false);
    expect(result.components.has('fixture_cycle_a')).toBe(false);
    expect(result.components.has('fixture_cycle_b')).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'fixture_cycle_a_recipe',
        path: '.components[0][0].item',
        code: 'component-unavailable',
      }),
    );
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'fixture_cycle_b_recipe',
        path: '.components[0][0].item',
        code: 'component-unavailable',
      }),
    );
  });

  it('hard-checks positive skill requirements against reachable practice sources', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.recipes.set('fixture_practice', {
      id: 'fixture_practice',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'wooden_plank', count: 1 },
      timeGameMinutes: gameMinutes(1),
      components: [[{ item: 'stick', count: 1 }]],
      qualities: {},
      skills: { crafting: 1 },
    });
    const result = checkReachability(registry, {
      mode: 'any-alternative',
      startingKnownRecipes: new Set(['fixture_practice']),
    });
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'fixture_practice',
        path: '.skills.crafting',
        code: 'skill-unavailable',
      }),
    );
  });

  it('hard-rejects unknown knowledge and prevents its result from grounding a starting-known recipe', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.items.set('unlearned_tool', {
      id: 'unlearned_tool',
      workInProgress: false,
      name: 'Unlearned tool',
      category: 'tool',
      weight: 1,
      size: [1, 1],
      tool: { qualities: { cutting: 2 } },
    });
    const supplier = {
      id: 'unlearned',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'unlearned_tool', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'rag', count: 1 }]],
    };
    registry.recipes.set(supplier.id, supplier);
    registry.recipes.set('torch', {
      ...supplier,
      id: 'torch',
      result: { item: 'torch', count: 1 },
      qualities: { cutting: 2 },
      components: [[{ item: 'unlearned_tool', count: 1 }]],
    });
    const startingKnownRecipes = defaultKnownRecipes(registry);
    const unknown = checkReachability(registry, { mode: 'any-alternative', startingKnownRecipes });
    expect(unknown.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'unlearned',
        path: '.knowledge',
        code: 'unlock-unavailable',
      }),
    );
    expect(unknown.components.has('unlearned_tool')).toBe(false);
    expect(unknown.toolReachable.has('unlearned_tool')).toBe(false);
    expect(unknown.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'torch',
        path: '.components[0][0].item',
      }),
    );
    // Same content/stock; changing only the supplier to a real starting-known recipe grounds it.
    registry.recipes.delete('unlearned');
    registry.recipes.set('candle', { ...supplier, id: 'candle' });
    const known = checkReachability(registry, { mode: 'any-alternative', startingKnownRecipes });
    expect(known.issues).toEqual([]);
    expect(known.components.has('unlearned_tool')).toBe(true);
    expect(known.toolReachable.has('torch')).toBe(true);
  });

  it('advances skill unlocks step-by-step through tier ceilings without jumping past the practice cap', () => {
    const registry = knowledgeFixture([
      { id: 'fixture_tier0', skills: { crafting: 0 } },
      { id: 'fixture_tier1', skills: { crafting: 1 }, skillUnlock: { skill: 'crafting', level: 1 } },
      { id: 'fixture_tier2', skills: {}, skillUnlock: { skill: 'crafting', level: 2 } },
      { id: 'fixture_too_high', skills: {}, skillUnlock: { skill: 'crafting', level: 3 } },
    ]);
    const result = checkReachability(registry, {
      ...noWorldSources,
      startingKnownRecipes: new Set(['fixture_tier0']),
    });
    expect(result.toolReachable.has('fixture_tier1_result')).toBe(true);
    expect(result.toolReachable.has('fixture_tier2_result')).toBe(true);
    expect(result.toolReachable.has('fixture_too_high_result')).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ recipe: 'fixture_too_high', path: '.skillUnlock' }));
  });

  it('rejects an unlock that is its own skill practice source and identifies that skill', () => {
    const registry = knowledgeFixture([
      { id: 'fixture_self_unlock', skills: { crafting: 0 }, skillUnlock: { skill: 'crafting', level: 1 } },
    ]);
    const result = checkReachability(registry, { ...noWorldSources, startingKnownRecipes: new Set() });
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        recipe: 'fixture_self_unlock',
        path: '.skillUnlock',
        message: expect.stringContaining('crafting'),
      }),
    );
    expect(result.components.has('fixture_self_unlock_result')).toBe(false);
    expect(result.toolReachable.has('fixture_self_unlock_result')).toBe(false);
  });

  it('seeds level-zero unlock knowledge without any practice source', () => {
    const registry = knowledgeFixture([
      { id: 'fixture_zero_unlock', skills: {}, skillUnlock: { skill: 'crafting', level: 0 } },
    ]);
    const result = checkReachability(registry, { ...noWorldSources, startingKnownRecipes: new Set() });
    expect(result.issues).toEqual([]);
    expect(result.toolReachable.has('fixture_zero_unlock_result')).toBe(true);
  });

  it('propagates knowledge through an unlocked recipe that alone grounds the next skill', () => {
    const registry = knowledgeFixture([
      { id: 'fixture_second_unlock', skills: {}, skillUnlock: { skill: 'mechanics', level: 1 } },
      {
        id: 'fixture_first_unlock',
        skills: { mechanics: 0 },
        skillUnlock: { skill: 'crafting', level: 1 },
      },
      { id: 'fixture_practice', skills: { crafting: 0 } },
    ]);
    const result = checkReachability(registry, {
      ...noWorldSources,
      startingKnownRecipes: new Set(['fixture_practice']),
    });
    expect(result.issues).toEqual([]);
    for (const item of ['fixture_first_unlock_result', 'fixture_second_unlock_result']) {
      expect(result.components.has(item)).toBe(true);
      expect(result.toolReachable.has(item)).toBe(true);
    }
  });

  it('accepts book knowledge only when a teaching book is reachable in placed loot', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.recipes.set('learned_from_book', {
      id: 'learned_from_book',
      skillUnlock: { skill: 'crafting', level: 1 },
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'torch', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'rag', count: 1 }]],
    });
    registry.items.set('field_manual', {
      ...registry.items.get('field_manual')!,
      book: { title: 'Field Manual', recipes: ['learned_from_book'], readingGameMinutes: gameMinutes(5) },
    });
    const withBook = checkReachability(registry, anyMode);
    expect(withBook.found.has('field_manual')).toBe(true);
    expect(withBook.issues).toEqual([]);

    for (const [id, table] of registry.loot) {
      registry.loot.set(id, { ...table, entries: table.entries.filter((entry) => entry.item !== 'field_manual') });
    }
    expect(checkReachability(registry, anyMode).issues).toContainEqual(
      expect.objectContaining({
        recipe: 'learned_from_book',
        path: '.skillUnlock',
        code: 'unlock-unavailable',
      }),
    );
  });

  it('seeds only actual placed overrides, positive nested counts and spawnable actor loot', () => {
    const registry = fresh();
    registry.templates.clear();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.layouts.set('fixture_sources', {
      id: 'fixture_sources',
      lootContext: fixtureLootContext(),
      bounds: { x0: 0, z0: 0, x1: 16, z1: 16 },
      ground: 0,
      terrain: [],
      buildings: [{ template: 'shed', position: [0, 0, 0], rotation: 0 }],
      player: { position: [0, 0, 0], bearing: 0 },
      actors: [{ type: 'fixture_direct', position: [8, 0, 8] }],
      hordes: [{ id: 'fixture_horde', position: [12, 0, 12] }],
      woodlands: [],
      tracks: [],
    });
    const names = [
      'direct',
      'override',
      'nested',
      'spawned',
      'wanderer',
      'routed',
      'default',
      'unused',
      'unplaced',
      'zero_spawn',
      'zero_roll',
      'zero_count',
    ];
    for (const id of names) {
      registry.items.set(id, {
        id,
        workInProgress: false,
        name: id,
        category: 'material',
        weight: 1,
        size: [1, 1],
      });
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
      registry.loot.set(id, { id, rolls: [1, 1], entries: [{ id, item: id, weight: 1 }] });
    }
    registry.loot.set('nested', {
      id: 'nested',
      rolls: [0, 1],
      entries: [
        { id: 'nested', item: 'nested', weight: 1, count: [0, 1] },
        { id: 'zero_roll', table: 'zero_roll', weight: 1 },
        { id: 'zero_count', table: 'zero_count', weight: 1 },
      ],
    });
    registry.loot.set('zero_roll', {
      id: 'zero_roll',
      rolls: [0, 0],
      entries: [{ id: 'zero_roll', item: 'zero_roll', weight: 1 }],
    });
    registry.loot.set('zero_count', {
      id: 'zero_count',
      rolls: [1, 1],
      entries: [{ id: 'zero_count', item: 'zero_count', weight: 1, count: [0, 0] }],
    });
    registry.loot.set('override', {
      id: 'override',
      rolls: [1, 1],
      entries: [
        { id: 'override', item: 'override', weight: 1 },
        { id: 'nested', table: 'nested', weight: 1 },
      ],
    });
    registry.furniture.set('fixture_crate', {
      id: 'fixture_crate',
      name: 'Crate',
      size: [1, 1, 1],
      color: '#000000',
      solid: false,
      container: { pockets: [{ grid: [1, 1], handlingSimSeconds: simSeconds(1) }] },
      workstation: { id: 'placed_bench', qualities: { sawing: 1 }, workFactorBonus: 0.2 },
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
    });
    const shambler = registry.actors.get('shambler')!;
    registry.actors.set('shambler', { ...shambler, loot: 'wanderer' });
    registry.actors.set('fixture_spawn', {
      ...shambler,
      id: 'fixture_spawn',
      capability: undefined,
      loot: 'spawned',
      authoredOnly: true,
    });
    registry.actors.set('fixture_routed', {
      ...shambler,
      id: 'fixture_routed',
      capability: undefined,
      loot: 'routed',
      authoredOnly: true,
    });
    registry.actors.set('fixture_direct', {
      ...shambler,
      id: 'fixture_direct',
      capability: undefined,
      loot: 'direct',
      authoredOnly: true,
    });
    registry.actors.set('fixture_zero', {
      ...shambler,
      id: 'fixture_zero',
      capability: undefined,
      loot: 'zero_spawn',
      spawnWeight: 0,
    });
    registry.templates.set('shed', {
      id: 'shed',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['FZ0']],
      palette: Object.fromEntries([
        ['F', { furniture: 'fixture_crate', loot: 'override' }],
        ['Z', { spawn: 'fixture_spawn', chance: 0.5 }],
        ['0', { spawn: 'fixture_zero', chance: 0 }],
        ['U', { furniture: 'fixture_crate', loot: 'unused' }],
      ]),
    });
    registry.templates.set('not_placed', {
      id: 'not_placed',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['F']],
      palette: Object.fromEntries([['F', { furniture: 'fixture_crate', loot: 'unplaced' }]]),
    });
    const result = checkReachability(registry, anyMode);
    for (const item of ['nested', 'override', 'spawned', 'wanderer', 'direct']) {
      expect(result.found.has(item)).toBe(true);
    }
    for (const item of ['zero_spawn', 'unused', 'unplaced', 'routed']) {
      expect(result.found.has(item)).toBe(false);
    }
    expect(result.workstations.has('placed_bench')).toBe(true);
    const layout = registry.layouts.get('fixture_sources')!;
    registry.layouts.set(layout.id, {
      ...layout,
      hordes: [{ ...layout.hordes![0]!, type: 'fixture_routed' }],
    });
    const routed = checkReachability(registry, anyMode);
    expect(routed.found.has('routed')).toBe(true);
    expect(routed.found.has('wanderer')).toBe(false);
  });

  it('excludes demo layouts as sources while retaining ordinary authored-site loot', () => {
    const registry = fresh();
    registry.items.set('fixture_demo_fixed', {
      id: 'fixture_demo_fixed',
      workInProgress: false,
      name: 'Fixture fixed item',
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    registry.items.set('fixture_demo_table_item', {
      id: 'fixture_demo_table_item',
      workInProgress: false,
      name: 'Fixture table item',
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    registry.itemEconomy.set('fixture_demo_table_item', {
      id: 'fixture_demo_table_item',
      ...fixtureEconomy(),
      notLoot: false,
    });
    registry.loot.set('fixture_demo_table', {
      id: 'fixture_demo_table',
      rolls: [1, 1],
      entries: [{ id: 'fixture_demo_table_item', item: 'fixture_demo_table_item', weight: 1 }],
    });
    registry.furniture.set('fixture_demo_container', {
      ...registry.furniture.get('crate')!,
      id: 'fixture_demo_container',
    });
    registry.templates.set('fixture_demo_template', {
      id: 'fixture_demo_template',
      lootContext: fixtureLootContext(),
      size: [2, 2, 2],
      layers: [
        ['CC', 'CC'],
        ['CC', 'CC'],
      ],
      palette: { C: { furniture: 'fixture_demo_container', loot: 'fixture_demo_table' } },
    });
    const layout: SiteLayoutDef = {
      id: 'fixture_site',
      lootContext: fixtureLootContext(),
      demo: true,
      bounds: { x0: 0, z0: 0, x1: 5, z1: 5 },
      ground: 0,
      terrain: [],
      buildings: [
        {
          template: 'fixture_demo_template',
          lootContext: fixtureLootContext(),
          position: [1, 0, 1],
          rotation: 0,
          fixedLoot: [{ at: [0, 0, 0], items: [{ item: 'fixture_demo_fixed' }] }],
        },
      ],
      player: { position: [1, 0.5, 1], bearing: 0 },
      actors: [],
      woodlands: [],
      tracks: [],
    };
    registry.layouts.set(layout.id, layout);

    const demo = checkReachability(registry, anyMode);
    expect(demo.found.has('fixture_demo_fixed')).toBe(false);
    expect(demo.found.has('fixture_demo_table_item')).toBe(false);

    registry.layouts.set(layout.id, { ...layout, demo: false });
    const authored = checkReachability(registry, anyMode);
    expect(authored.found.has('fixture_demo_fixed')).toBe(true);
    expect(authored.found.has('fixture_demo_table_item')).toBe(true);
  });

  it('closes found items over authored disassembly and salvage outputs in both reachability sets', () => {
    const registry = fresh();
    for (const id of [
      'fixture_yield_source',
      'fixture_salvage_source',
      'fixture_yield_output',
      'fixture_salvage_output',
    ]) {
      registry.items.set(id, {
        id,
        workInProgress: false,
        name: id,
        category: 'material',
        weight: 1,
        size: [1, 1],
      });
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    registry.items.set('fixture_yield_source', {
      ...registry.items.get('fixture_yield_source')!,
      disassembly: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting',
        yields: [{ item: 'fixture_yield_output', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
      },
    });
    registry.items.set('fixture_salvage_source', {
      ...registry.items.get('fixture_salvage_source')!,
      salvage: [{ item: 'fixture_salvage_output', count: 1 }],
    });
    const junk = registry.loot.get('junk')!;
    registry.loot.set('junk', {
      ...junk,
      entries: [
        ...junk.entries,
        { id: 'fixture_yield_source', item: 'fixture_yield_source', weight: 1 },
        { id: 'fixture_salvage_source', item: 'fixture_salvage_source', weight: 1 },
      ],
    });
    const result = checkReachability(registry, anyMode);
    expect(result.found.has('fixture_yield_source')).toBe(true);
    expect(result.found.has('fixture_salvage_source')).toBe(true);
    for (const id of ['fixture_yield_output', 'fixture_salvage_output']) {
      expect(result.components.has(id)).toBe(true);
      expect(result.toolReachable.has(id)).toBe(true);
    }
  });

  it('follows unpacking and empty vessels without making retained food loose stock', () => {
    const registry = fresh();
    for (const [id, unpack] of [
      ['fixture_outer_box', { item: 'fixture_inner_box', count: 1, simSeconds: simSeconds(1) }],
      ['fixture_inner_box', { item: 'fixture_unpacked_payload', count: 1, simSeconds: simSeconds(1) }],
      ['fixture_unpacked_payload', undefined],
      ['fixture_empty_vessel', undefined],
      ['fixture_retained_food', undefined],
    ] as const) {
      registry.items.set(id, {
        id,
        workInProgress: false,
        name: id,
        category: 'material',
        weight: 1,
        size: [1, 1],
        ...(unpack ? { unpack } : {}),
        ...(id === 'fixture_retained_food'
          ? { food: { calories: 1, water: 0, consumeSimSeconds: simSeconds(1) } }
          : {}),
      });
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    registry.items.set('fixture_unpacked_payload', {
      ...registry.items.get('fixture_unpacked_payload')!,
      serving: { food: 'fixture_retained_food', empty: 'fixture_empty_vessel' },
    });
    const junk = registry.loot.get('junk')!;
    registry.loot.set('junk', {
      ...junk,
      entries: [...junk.entries, { id: 'fixture_outer_box', item: 'fixture_outer_box', weight: 1 }],
    });

    const result = checkReachability(registry, anyMode);
    expect(result.found.has('fixture_outer_box')).toBe(true);
    expect(result.components.has('fixture_retained_food')).toBe(false);
    for (const id of ['fixture_outer_box', 'fixture_inner_box', 'fixture_unpacked_payload', 'fixture_empty_vessel']) {
      expect(result.components.has(id)).toBe(true);
      expect(result.toolReachable.has(id)).toBe(true);
    }
  });

  it('unpacks recipe outputs into component and tool reachability', () => {
    const registry = fresh();
    registry.items.set('fixture_package_input', {
      id: 'fixture_package_input',
      workInProgress: false,
      name: 'Fixture package input',
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    registry.itemEconomy.set('fixture_package_input', {
      id: 'fixture_package_input',
      ...fixtureEconomy(),
      notLoot: false,
    });
    registry.items.set('fixture_crafted_package', {
      id: 'fixture_crafted_package',
      workInProgress: false,
      name: 'Fixture crafted package',
      category: 'material',
      weight: 1,
      size: [1, 1],
      unpack: { item: 'fixture_crafted_payload', count: 1, simSeconds: simSeconds(1) },
    });
    registry.items.set('fixture_crafted_payload', {
      id: 'fixture_crafted_payload',
      workInProgress: false,
      name: 'Fixture crafted payload',
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    const junk = registry.loot.get('junk')!;
    registry.loot.set('junk', {
      ...junk,
      entries: [...junk.entries, { id: 'fixture_package_input', item: 'fixture_package_input', weight: 1 }],
    });
    registry.recipes.set('fixture_make_package', {
      id: 'fixture_make_package',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fixture_crafted_package', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'fixture_package_input', count: 1 }]],
    });

    const result = checkReachability(registry, {
      mode: 'any-alternative',
      startingKnownRecipes: new Set(['fixture_make_package']),
    });
    expect(result.found.has('fixture_crafted_package')).toBe(false);
    expect(result.components.has('fixture_crafted_package')).toBe(true);
    expect(result.components.has('fixture_crafted_payload')).toBe(true);
    expect(result.toolReachable.has('fixture_crafted_payload')).toBe(true);
  });

  it('does not close over a yield that rounds to zero at top skill', () => {
    const registry = fresh();
    const source = 'fixture_zero_yield_source';
    const output = 'fixture_zero_yield_output';
    registry.items.set(source, {
      id: source,
      workInProgress: false,
      name: source,
      category: 'material',
      weight: 1,
      size: [1, 1],
      disassembly: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting',
        yields: [{ item: output, count: 1, fractions: [0.9], rounding: 'floor' }],
      },
    });
    registry.itemEconomy.set(source, { id: source, ...fixtureEconomy(), notLoot: false });
    registry.items.set(output, {
      id: output,
      workInProgress: false,
      name: output,
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    const junk = registry.loot.get('junk')!;
    registry.loot.set('junk', { ...junk, entries: [...junk.entries, { id: source, item: source, weight: 1 }] });

    const result = checkReachability(registry, anyMode);
    expect(result.found.has(source)).toBe(true);
    expect(result.components.has(output)).toBe(false);
    expect(result.toolReachable.has(output)).toBe(false);
  });

  it('requires the quality level, while allowing an independently found result to supply its own tool', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.items.get('hammer')!.tool = { qualities: { fixturePounding: 2 } };
    registry.recipes.set('candle', {
      id: 'candle',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'hammer', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: { fixturePounding: 3 },
      components: [[{ item: 'rag', count: 1 }]],
    });
    expect(
      checkReachability(registry, { mode: 'any-alternative', startingKnownRecipes: new Set(['candle']) }).issues.map(
        (issue) => issue.path,
      ),
    ).toEqual(['.qualities.fixturePounding']);
    registry.recipes.get('candle')!.qualities.fixturePounding = 2;
    expect(
      checkReachability(registry, { mode: 'any-alternative', startingKnownRecipes: new Set(['candle']) }).issues,
    ).toEqual([]);
  });

  it('grounds a multi-step crafted quality before use and never admits a self-requiring cyclic tool', () => {
    const registry = fresh();
    registry.recipes.clear();
    for (const [id, quality] of [
      ['crafted_tool', 'grounded'],
      ['cyclic_tool', 'cyclic'],
    ] as const) {
      registry.items.set(id, {
        id,
        workInProgress: false,
        name: id,
        category: 'tool',
        weight: 1,
        size: [1, 1],
        tool: { qualities: Object.fromEntries([[quality, 2]]) },
      });
    }
    for (const id of ['middle', 'missing_alternative', 'fixture_product']) {
      registry.items.set(id, {
        id,
        workInProgress: false,
        name: id,
        category: 'material',
        weight: 1,
        size: [1, 1],
      });
    }
    const recipe = (id: string, product: string, input: string, quality?: string) => ({
      id,
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: product, count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: quality ? Object.fromEntries([[quality, 2]]) : {},
      components: [[{ item: input, count: 1 }]],
    });
    // Deliberately reverse dependency order; at least three passes are needed.
    registry.recipes.set('consumer', recipe('consumer', 'fixture_product', 'crafted_tool', 'grounded'));
    registry.recipes.set('tool', recipe('tool', 'crafted_tool', 'middle'));
    registry.recipes.set('middle', {
      ...recipe('middle', 'middle', 'rag'),
      components: [
        [
          { item: 'missing_alternative', count: 1 },
          { item: 'rag', count: 1 },
        ],
      ],
    });
    registry.recipes.set('cycle', recipe('cycle', 'cyclic_tool', 'rag', 'cyclic'));
    const startingKnownRecipes = new Set(registry.recipes.keys());
    const result = checkReachability(registry, { mode: 'all-alternatives', startingKnownRecipes });
    expect(result.toolReachable.has('fixture_product')).toBe(true);
    expect(result.toolReachable.has('cyclic_tool')).toBe(false);
    expect(result.components.has('cyclic_tool')).toBe(false);
    expect(result.issues.filter((issue) => issue.path.startsWith('.components')).map((issue) => issue.path)).toEqual([
      '.components[0][0].item',
    ]);
    expect(result.issues.filter((issue) => issue.path.startsWith('.qualities')).map((issue) => issue.recipe)).toEqual([
      'cycle',
    ]);
  });
});
