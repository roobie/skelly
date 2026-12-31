// A wreck is a whole vehicle with parts missing, drawn from its placement's state
// (`packages/deadvox/docs/vehicles.md`, "Wrecks").

import type { Registry } from '@skelly/engine/content';
import type { EntitySpec } from '@skelly/engine/internal/core/blockEntities.ts';
import type { CitySite } from '@skelly/engine/internal/core/citySite.ts';
import { batteryCapacityMicrojoules, batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { toChunk } from '@skelly/engine/internal/core/coords.ts';
import {
  cityVehicleIssues,
  type LayoutVehicle,
  type ParkingSite,
  registerLayoutVehicles,
  resolveLayoutVehicles,
  resolveSiteVehicles,
} from '@skelly/engine/internal/core/layoutVehicles.ts';
import { parkedVehicleIssues } from '@skelly/engine/internal/core/parkedVehicles.ts';
import { ScenarioRouteSpace } from '@skelly/engine/internal/core/scenarioRoute.ts';
import { VehicleStateSchema } from '@skelly/engine/internal/core/schema/items.ts';
import type { Site } from '@skelly/engine/internal/core/site.ts';
import { compileTemplate, type Placement, placedVehicles } from '@skelly/engine/internal/core/templates.ts';
import { batteriesOf } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { placeFitting, vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { sweepReach } from '@skelly/engine/internal/core/vehiclePose.ts';
import {
  blockingBoxes,
  parkedOutline,
  parkedRoom,
  projectBuild,
  vehiclePartBoxesAt,
} from '@skelly/engine/internal/core/vehicleProjection.ts';
import { drawVehicleState, type HandSet } from '@skelly/engine/internal/core/vehicleState.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { starterRefusal } from '@skelly/engine/vehicles';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { type Motion, posePoint } from '@skelly/motion/motion';
import { safeParse } from 'valibot';
import { beforeAll, describe, expect, it } from 'vitest';
import { parkVehicles } from './parkVehicles.ts';
import {
  blockId,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  fixtureActorColumn,
  formatVersion,
  type Runtime,
  registry,
  scale,
  seed,
} from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';
import { ORIGIN } from './vehicleDriveReplaySupport.ts';
import { beside, carGame, FLAT, job, run, startEngine, takeOff } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

type Blueprint = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;

const spawn: [number, number, number] = [
  fixtureActorColumn[0] * 16 + 8.5,
  (scale.maxCy - 1) * 16 + 1.0001,
  fixtureActorColumn[1] * 16 + 8.5,
];
const floor = Math.floor(spawn[1]);
const states = [...registry.vehicleStates.values()];
/** What a wreck may not keep all of: without one of these it does not drive off. */
const NEEDED_TO_DRIVE: readonly string[] = ['wheel', 'battery', 'power', 'transmission'];

/** The fitting the military builds name their cargo space. */
const BED_SPACE = 'bed_cargo';
const roleOf = (part: string) => registry.items.get(part)!.vehicle!;
const blueprintOf = (id: string): Blueprint => registry.vehicleBlueprints.get(id)!;
const car = blueprintOf('hatchback');
const fittingsWith = ({ fittings }: Blueprint, capability: ReturnType<typeof roleOf>['capabilities'][number]) =>
  fittings.filter(({ part }) => roleOf(part).capabilities.includes(capability));
const wheelsOf = (blueprint: Blueprint): string[] => fittingsWith(blueprint, 'wheel').map(({ id }) => id);
/**
 * A door that swings out of the body's side, by what it is: a way in hinged upright, well off the centre line, which in
 * a vehicle's own frame is across `x`.
 */
const sideDoors = new Set(
  car.fittings
    .filter((fitting) => roleOf(fitting.part).capabilities.includes('entry'))
    .filter((fitting) =>
      placeFitting(registry, fitting).motion?.stages.some((stage) => {
        if (stage.kind !== 'hinge') {
          return false;
        }
        const { from, to } = stage.axis;
        const [x, y, z] = from.map((value, axis) => Math.abs(to[axis]! - value));
        return y! > x! && y! > z! && Math.abs(from[0]) > scale.blockSize;
      }),
    )
    .map(({ id }) => id),
);

/** A state of a test's own, differing from a shipped one in what it takes. */
const fixtureState = (groups: (typeof states)[number]['groups'], mustTake: string[]) => ({
  ...states[0]!,
  id: 'fixture_state',
  groups,
  mustTake,
});

const drawn = (blueprint: Blueprint, placementKey: string, state = states[0]!, hand: HandSet = {}) =>
  drawVehicleState(registry, { state, blueprint, placementKey, hand }, seed);

/** The first key whose wreck of `blueprint`, in the first state, is as asked. */
const keyWhere = (
  blueprint: Blueprint,
  is: (wreck: ReturnType<typeof drawn>) => boolean,
  hand: HandSet = {},
): string => {
  const key = Array.from({ length: 200 }, (_, at) => `wreck.${at}`).find((tried) =>
    is(drawn(blueprint, tried, states[0]!, hand)),
  );
  if (!key) {
    throw new Error(`No key draws the ${blueprint.id} the test asks for`);
  }
  return key;
};

/** A placement `at` blocks east of the spawn, standing on the floor. */
const placed = (blueprint: string, at: number, rest: Partial<LayoutVehicle> = {}): LayoutVehicle => ({
  blueprint,
  placementKey: `wreck.${at}`,
  facing: 'n',
  position: [spawn[0] + at, floor, spawn[2] + 2].map((value) => value * scale.blockSize) as [number, number, number],
  ...rest,
});

/** A whole car parked `blocks` to the side of the one at the spawn. */
const alongside = (blocks: number): LayoutVehicle => {
  const {
    position: [x, y, z],
  } = placed(car.id, 0);
  return placed(car.id, blocks, { position: [x, y, z + blocks * scale.blockSize] });
};

/** The floor's surface, in metres: what the sessions below stand their vehicles on. */
const groundAt = () => floor * scale.blockSize;

const session = (): Runtime => {
  const runtime = createRuntime(undefined, false, undefined, { spawn });
  for (let dx = -12; dx <= 12; dx++) {
    for (let dz = -12; dz <= 12; dz++) {
      runtime.world.setBlock(Math.floor(spawn[0]) + dx, floor - 1, Math.floor(spawn[2]) + dz, blockId('planks'));
    }
  }
  return runtime;
};

const park = (runtime: Pick<Runtime, 'inventory'>, vehicles: LayoutVehicle[], site: Partial<ParkingSite> = {}): void =>
  parkVehicles(runtime.inventory, vehicles, scale.blockSize, { groundAt, ...site });

const resume = async (runtime: Runtime): Promise<Runtime> =>
  createRuntime(
    (await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup })).snapshot,
  );

const builds = (runtime: Pick<Runtime, 'inventory'>) =>
  [...runtime.inventory.vehicles.records].map(([, vehicle]) => vehicle);
const openOf = (runtime: Pick<Runtime, 'inventory'>): string[] =>
  builds(runtime)[0]!
    .fittings.filter(({ open }) => open)
    .map(({ id }) => id);

/** How far over a floor, `ground` blocks up, the one build's lowest and highest solid points are, in metres. */
const extent = ({ inventory }: Pick<Runtime, 'inventory'>, ground: number): { bottom: number; top: number } => {
  const [[id]] = [...inventory.vehicles.records] as unknown as [[number]];
  const boxes = projectBuild(inventory.registry, inventory.vehicles, scale.blockSize, id).flatMap(blockingBoxes);
  const over = ground * scale.blockSize;
  return {
    bottom: Math.min(...boxes.map(({ min }) => min[1])) - over,
    top: Math.max(...boxes.map(({ max }) => max[1])) - over,
  };
};

const issuesWith = (
  state: (typeof states)[number],
  vehicle: Parameters<typeof parkedVehicleIssues>[1][number],
): string[] => {
  const content = { ...registry, vehicleStates: new Map([[state.id, state]]) } as Registry;
  return parkedVehicleIssues(content, [{ ...vehicle, state: state.id }]).map(([, path]) => path);
};

describe('the draw of a wreck', () => {
  it("leaves every other part's number as it was when a blueprint gains a part", () => {
    const mirror = car.fittings.find(({ part }) => roleOf(part).group === 'mirror')!;
    const grown = { ...car, fittings: [{ ...mirror, id: 'added_mirror' }, ...car.fittings] };
    for (let at = 0; at < 8; at++) {
      const before = drawn(car, `wreck.${at}`);
      const after = drawn(grown, `wreck.${at}`);
      const others = (ids: readonly string[]) => ids.filter((id) => id !== 'added_mirror');
      const wear = Object.fromEntries(Object.entries(after.wear).filter(([id]) => id !== 'added_mirror'));
      expect({ ...after, removed: others(after.removed), open: others(after.open), wear }).toEqual(before);
    }
  });

  it('takes what rests on a part it takes', () => {
    const state = fixtureState({ power: { gone: 1 } }, ['power']);
    const gone = new Set(drawn(car, 'wreck.0', state).removed);
    const resting = car.fittings.filter(({ supportedBy }) => supportedBy.some((support) => gone.has(support)));
    expect(resting).not.toEqual([]);
    expect(resting.filter(({ id }) => !gone.has(id))).toEqual([]);
  });

  it('takes the rest of the wheels when the placement takes one', () => {
    const [one] = wheelsOf(car);
    const state = fixtureState({ wheel: { gone: 0.01, together: true } }, ['wheel']);
    const { removed } = drawn(car, 'wreck.0', state, { removed: [one!] });
    expect(removed).toEqual(expect.arrayContaining(wheelsOf(car)));
  });

  it('takes a part named like a group by itself', () => {
    const mirror = car.fittings.find(({ part }) => roleOf(part).group === 'mirror')!;
    const renamed = {
      ...car,
      fittings: car.fittings.map((fitting) => (fitting.id === mirror.id ? { ...fitting, id: 'wheel' } : fitting)),
    };
    const state = fixtureState({ wheel: { gone: 1, together: true }, mirror: { gone: 0 } }, ['wheel']);
    const { removed } = drawn(renamed, 'wreck.0', state);
    expect(removed).toEqual(expect.arrayContaining(wheelsOf(car)));
    expect(removed).not.toContain('wheel');
  });

  it('stands a cover open for a part gone from behind it, and for an engine gone, but not for one beside it', () => {
    const [battery] = fittingsWith(car, 'battery');
    const cover = car.fittings.find(({ id }) => id === battery!.behind)!;
    const moved = new Set([battery!.id, ...battery!.supportedBy]);
    // The same car with its battery and tray clear of the bonnet, the battery behind nothing.
    const apart = {
      ...car,
      fittings: car.fittings.map((fitting) => {
        if (!moved.has(fitting.id)) {
          return fitting;
        }
        const { behind: _, ...uncovered } = fitting;
        const [x, y, z] = fitting.at;
        return { ...uncovered, at: [x, y, z - 2.2] as [number, number, number] };
      }),
    };
    expect(vehicleContentIssues({ ...registry, vehicleBlueprints: new Map([[apart.id, apart]]) } as Registry)).toEqual(
      [],
    );
    const openFor = (blueprint: Blueprint, lost: 'battery' | 'power') =>
      drawn(
        blueprint,
        'wreck.0',
        fixtureState(
          {
            battery: { gone: lost === 'battery' ? 1 : 0, together: true },
            power: { gone: lost === 'power' ? 1 : 0 },
            bonnet: { ...states[0]!.groups.bonnet!, gone: 0, standsOpen: 0 },
          },
          [lost],
        ),
      ).open;
    expect(openFor(car, 'battery')).toContain(cover.id);
    expect(openFor(apart, 'battery')).not.toContain(cover.id);
    expect(openFor(car, 'power')).toContain(cover.id);
    expect(openFor(apart, 'power')).toContain(cover.id);
  });

  it('leaves each part its placement names by hand as the placement has it', () => {
    const [battery] = fittingsWith(car, 'battery');
    const mirror = car.fittings.find(({ part }) => roleOf(part).group === 'mirror')!;
    const wheels = wheelsOf(car);
    const hand = {
      wear: { [mirror.id]: 0.25 },
      charge: { [battery!.id]: 0.75 },
      open: [car.fittings.find(({ part }) => roleOf(part).opening)!.id],
      removed: wheels,
    };
    // A wreck that would lose its battery, were nothing said of the battery.
    const { charge: _, ...unsaid } = hand;
    const key = keyWhere(car, ({ removed }) => removed.includes(battery!.id), unsaid);
    for (const state of states) {
      const wreck = drawn(car, key, state, hand);
      expect(wreck.wear[mirror.id]).toBe(0.25);
      expect(wreck.removed).not.toContain(mirror.id);
      expect(wreck.charge[battery!.id]).toBe(0.75);
      expect(wreck.removed).not.toContain(battery!.id);
      expect(wreck.open).toContain(hand.open[0]);
      expect(wreck.removed).not.toContain(hand.open[0]);
      expect(wreck.removed).toEqual(expect.arrayContaining(wheels));
    }
  });
});

sweepGroup('every state on every whole blueprint', () => {
  it('leaves no part resting on one that is gone, and always takes a wheel, the battery, engine or gearbox', () => {
    const whole = [...registry.vehicleBlueprints.values()].filter(
      ({ id }) => parkedVehicleIssues(registry, [{ blueprint: id, placementKey: 'probe' }]).length === 0,
    );
    const wrong = states.flatMap((state) =>
      whole.flatMap((blueprint) =>
        Array.from({ length: 60 }, (_, at) => `wreck.${at}`).flatMap((key) => {
          const gone = new Set(drawn(blueprint, key, state).removed);
          const hanging = blueprint.fittings.some(
            ({ id, supportedBy }) => !gone.has(id) && supportedBy.some((support) => gone.has(support)),
          );
          const took = blueprint.fittings.some(
            ({ id, part }) => gone.has(id) && roleOf(part).capabilities.some((c) => NEEDED_TO_DRIVE.includes(c)),
          );
          return took && !hanging ? [] : [`${state.id} ${blueprint.id} ${key}${hanging ? ' hanging' : ' spared'}`];
        }),
      ),
    );
    expect(whole).not.toEqual([]);
    expect(wrong).toEqual([]);
  });
});

describe('a wreck in the world', () => {
  const yard = () =>
    [car.id, 'saloon', 'military_cargo_truck'].map((id, at) =>
      placed(id, at * 20, { state: states[at % states.length]!.id }),
    );

  it('is the same wreck in another session and after a save and a load, and its save holds no part list', async () => {
    const one = session();
    const two = session();
    park(one, yard());
    park(two, yard());
    for (const { placementKey } of yard()) {
      expect(one.inventory.vehicles.idForPlacementKey(placementKey), placementKey).toBeDefined();
    }
    expect(builds(two)).toEqual(builds(one));
    for (const { vehicle } of capture(one).world.vehicles.instances) {
      expect(vehicle).not.toHaveProperty('fittings');
    }
    expect(builds(await resume(one))).toEqual(builds(one));
  });

  it('lies, made without its wheels, as low as a car whose wheels the player took off', () => {
    const made = session();
    park(made, [placed(car.id, 0, { removed: wheelsOf(car) })]);

    const robbed = carGame(car.id);
    const [, ground] = ORIGIN;
    const standing = extent(robbed, ground);
    takeOff(robbed, wheelsOf(car));
    const [lying, born] = [extent(robbed, ground), extent(made, floor)];
    // Well under where its wheels held it, so the two agree on lying and not on never having moved.
    expect(standing.top - lying.top).toBeGreaterThan(0.1);
    expect(Math.abs(born.top - lying.top)).toBeLessThan(0.02);
    expect(Math.abs(born.bottom - lying.bottom)).toBeLessThan(0.02);
  });

  it('leaves some batteries flat and others charged, each the same after a save and a load', async () => {
    const [battery] = fittingsWith(car, 'battery');
    const kept = (flat: boolean) =>
      keyWhere(car, ({ removed, charge }) => !removed.includes(battery!.id) && (charge[battery!.id] === 0) === flat);
    const runtime = session();
    park(runtime, [
      placed(car.id, 0, { placementKey: kept(true), state: states[0]!.id }),
      placed(car.id, 20, { placementKey: kept(false), state: states[0]!.id }),
    ]);
    const held = (parked: Runtime) =>
      builds(parked)
        .flatMap((build) => batteriesOf(registry, build))
        .map(({ item }) => batteryEnergy(registry, item));

    const [none, some] = held(runtime);
    expect(none).toBe(0);
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThanOrEqual(states[0]!.battery.most * batteryCapacityMicrojoules(registry, battery!.part)!);
    expect(held(await resume(runtime))).toEqual([none, some]);
  });

  it('refuses a wreck that lost only its battery at the starter, and starts it once a charged one is fitted', () => {
    const [battery] = fittingsWith(car, 'battery');
    const state = {
      ...fixtureState({ battery: { gone: 1 } }, ['battery']),
      // Some fuel in every tank, so the battery is all it lacks.
      fuel: { dry: 0, most: 0.5 },
    };
    const content = { ...registry, vehicleStates: new Map([[state.id, state]]) } as Registry;
    const game = carGame(car.id, undefined, undefined, content);
    const [x, ground, z] = ORIGIN;
    const origin: [number, number, number] = [x - 24, ground, z];
    const wreck: LayoutVehicle = {
      blueprint: car.id,
      placementKey: 'wreck.battery',
      facing: 'n',
      position: origin.map((value) => value * scale.blockSize) as [number, number, number],
      state: state.id,
    };
    park(game, [wreck], { groundAt: () => ground * scale.blockSize });
    const id = game.inventory.vehicles.idForPlacementKey(wreck.placementKey)!;
    const build = () => game.inventory.vehicles.get(id)!;
    expect(starterRefusal(content, build())).toBe('noBattery');

    game.session.body.pos = beside(content, car.id, origin, FLAT);
    game.layTools();
    const worked = { ...game, id };
    const spare = worked.inHand(battery!.part);
    if (battery!.behind !== undefined) {
      expect(worked.session.operateVehiclePart(id, battery!.behind)).toBeUndefined();
      run(worked, () => build().fittings.some((fitting) => fitting.id === battery!.behind && fitting.open === true));
    }
    job(worked, battery!.id, spare);
    expect(starterRefusal(content, build())).toBeUndefined();
    expect(worked.session.seat.sit(id)).toBe('seated');
    worked.frames(2);
    startEngine(worked);
    expect(worked.inventory.vehicles.driven(id)?.powertrain?.running).toBe(true);
  });

  it('keeps shut a part its state stood open where there is no room for it, also after a load', async () => {
    const key = keyWhere(car, ({ open }) => open.length > 0);
    const placement = placed(car.id, 0, { placementKey: key, state: states[0]!.id });

    const clear = session();
    park(clear, [placement]);
    expect(openOf(clear)).not.toEqual([]);

    const walled = session();
    park(walled, [placement], { walls: () => true });
    expect(openOf(walled)).toEqual([]);
    expect(capture(walled).world.vehicles.instances[0]!.vehicle).not.toHaveProperty('fittings');
    expect(openOf(await resume(walled))).toEqual([]);
  });

  it('keeps shut a side door a state stood open against the car parked beside it', () => {
    const key = keyWhere(car, ({ open }) => open.some((id) => sideDoors.has(id)));
    const placement = placed(car.id, 0, { placementKey: key, state: states[0]!.id });
    const alone = session();
    park(alone, [placement]);
    const door = openOf(alone).find((id) => sideDoors.has(id));
    expect(door).toBeDefined();

    const flanked = session();
    // A car's width and a little over to each side, so a door has nowhere to go.
    park(flanked, [placement, alongside(-5), alongside(5)]);
    expect(openOf(flanked)).not.toContain(door);
  });

  /** A wall a block thick and `length` long, along x, its lowest corner at `origin`. */
  const wallAt = (origin: Vec3, length: number): Placement => ({
    template: compileTemplate(registry, {
      id: 'fixture_wall',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [length, 3, 1],
      palette: { '#': 'planks' },
      layers: Array.from({ length: 3 }, () => ['#'.repeat(length)]),
    }),
    origin,
    turn: 0,
  });

  type Walled = Pick<Site, 'placements' | 'terrain'>;

  it.each([
    [
      'a building that parks no vehicle',
      (walls: Vec3[], length: number): Walled => ({
        placements: walls.map((origin) => wallAt(origin, length)),
        terrain: { kind: 'natural' },
      }),
    ],
    [
      "a city's own structure",
      (walls: Vec3[], length: number): Walled => ({
        terrain: {
          kind: 'city',
          structures: walls.map(([x, y, z]) => ({
            min: [x, y, z],
            max: [x + length, y + 3, z + 1],
            block: blockId('planks'),
          })),
        } as unknown as Walled['terrain'],
      }),
    ],
  ])('keeps shut a side door a state stood open against %s', (_name, built) => {
    const key = keyWhere(car, ({ open }) => open.some((id) => sideDoors.has(id)));
    const placement = placed(car.id, 0, { placementKey: key, state: states[0]!.id });
    const { x0, z0, x1, z1 } = parkedOutline(registry, placement);
    const [west, north, east, south] = [x0, z0, x1, z1].map((value) => value / scale.blockSize);
    // A wall hard against each side of the car, so a side door has nowhere to go.
    const walls = [Math.floor(north!) - 1, Math.ceil(south!)].map((z): Vec3 => [Math.floor(west!), floor, z]);
    const shutIn = (site: Walled) =>
      resolveSiteVehicles(registry, { ...site, vehicles: [placement] }, { blockSize: scale.blockSize, seed, groundAt })
        .vehicles[0]!.inputs.shut ?? [];

    expect(shutIn({ terrain: { kind: 'natural' } }).filter((id) => sideDoors.has(id))).toEqual([]);
    expect(shutIn(built(walls, Math.ceil(east!) - Math.floor(west!))).some((id) => sideDoors.has(id))).toBe(true);
  });

  /** A spot in metres where `door` of the car at `placement` swings to, outside everything the car takes shut. */
  const besideTheOpen = (placement: LayoutVehicle, door: string): Vec3 => {
    const runtime = session();
    park(runtime, [{ ...placement, open: [door] }]);
    const [[id]] = [...runtime.inventory.vehicles.records] as unknown as [[number]];
    const [box] = vehiclePartBoxesAt(registry, runtime.inventory.vehicles, scale.blockSize, {
      vehicleId: id,
      fittingId: door,
      clock: 1,
    });
    const { z0, z1 } = parkedOutline(registry, placement);
    const [low, high] = [box!.min[2], box!.max[2]];
    const z = high - z1 > z0 - low ? high : low;
    if (z >= z0 && z <= z1) {
      throw new Error(`The open ${door} stays inside the room the car takes shut`);
    }
    return [(box!.min[0] + box!.max[0]) / 2, floor * scale.blockSize, z];
  };

  type Starting = Partial<Pick<Site, 'spawn' | 'actorSpawns' | 'hordeSpawns'>>;
  const horder = registry.actors.get('shambler')!;

  /** Where the game stands each member of a horde it releases, in blocks from the centre it releases them at. */
  const releasedAbout = (members: number): Vec3[] => {
    const runtime = session();
    runtime.actors.addHorde('probe', horder, spawn, members);
    return [...runtime.actors.store.entries()]
      .map(([, actor]) => actor)
      .filter((actor) => actor.agent?.hordeId === 'probe')
      .map(({ body: { pos } }) => [pos[0] - spawn[0], 0, pos[2] - spawn[2]]);
  };

  /** A horde whose member `member`, counted from the first, the game stands at `feet` metres; its centre elsewhere. */
  const hordeWithMemberAt = (feet: Vec3, member: number, height = feet[1]): Starting => {
    const [dx, , dz] = releasedAbout(member + 1)[member]!;
    const pos: Vec3 = [feet[0] / scale.blockSize - dx, height / scale.blockSize, feet[2] / scale.blockSize - dz];
    return { hordeSpawns: [{ id: 'fixture_horde', type: horder.id, members: member + 1, pos }] };
  };

  it.each<[string, (feet: Vec3) => Starting]>([
    ['the player spawn', (feet) => ({ spawn: { pos: feet, yaw: 0 } })],
    [
      'an actor',
      (feet) => ({
        actorSpawns: [
          {
            spawn: { type: horder.id, pos: feet.map((value) => value / scale.blockSize) as Vec3 },
            building: undefined,
          },
        ],
      }),
    ],
    ["a horde's first member", (feet) => hordeWithMemberAt(feet, 0)],
    ['a far member of a horde', (feet) => hordeWithMemberAt(feet, 80)],
  ])('keeps shut a side door a state stood open into %s', (_name, standingThere) => {
    const key = keyWhere(car, ({ open }) => open.some((id) => sideDoors.has(id)));
    const placement = placed(car.id, 0, { placementKey: key, state: states[0]!.id });
    const alone = session();
    park(alone, [placement]);
    const door = openOf(alone).find((id) => sideDoors.has(id))!;
    const there = standingThere(besideTheOpen(placement, door));
    const shutIn = (site: Starting) =>
      resolveSiteVehicles(
        registry,
        { terrain: { kind: 'natural' }, ...site, vehicles: [placement] },
        { blockSize: scale.blockSize, seed, groundAt },
      ).vehicles[0]!.inputs.shut ?? [];

    expect(shutIn({})).not.toContain(door);
    expect(shutIn(there)).toContain(door);
  });

  describe('the clearance of a car a city stands', () => {
    type Stood = Parameters<typeof cityVehicleIssues>[0];
    const car0 = placed(car.id, 0);
    const [x, , z] = car0.position.map((value) => value / scale.blockSize) as Vec3;
    const clear: Stood = {
      registry,
      vehicles: [car0],
      placements: [],
      terrain: { kind: 'natural' },
      bounds: { x0: x - 16, z0: z - 16, x1: x + 16, z1: z + 16 },
      spawn: { pos: [car0.position[0] + 8, car0.position[1], car0.position[2]], yaw: 0 },
      actorSpawns: [],
      hordeSpawns: [],
    };
    const floored = { built: () => true, groundAt, vehicleBoxes: () => [] };
    const actor = registry.actors.keys().next().value!;
    const beneath = (type: string): Stood['actorSpawns'] => [
      { spawn: { type, pos: [x, floor, z] }, building: undefined },
    ];

    it('finds nothing where it is clear', () => {
      expect(cityVehicleIssues(clear, floored)).toEqual([]);
    });

    it.each<[string, Partial<Stood>, typeof floored]>([
      ['in a wall', { placements: [wallAt([Math.floor(x) - 4, floor, Math.floor(z)], 8)] }, floored],
      ['over another car', { vehicles: [car0, { ...car0, placementKey: 'wreck.other' }] }, floored],
      ['on someone who starts there', { actorSpawns: beneath(actor) }, floored],
      ['outside the city', { bounds: { x0: x, z0: z, x1: x + 1, z1: z + 1 } }, floored],
      ['with no floor under it', {}, { ...floored, built: () => false }],
    ])('reports a car that stands %s', (_name, over, under) => {
      expect(cityVehicleIssues({ ...clear, ...over }, under)).not.toEqual([]);
    });

    /** A city of the natural ground with no buildings, as the certificate's route space reads one. */
    const bare = (over: Partial<Stood>, furniture: readonly EntitySpec[] = []) =>
      ({
        ...clear,
        seed,
        furnitureIn: (cx: number, cz: number) =>
          furniture
            .filter(({ pos }) => toChunk(pos[0]) === cx && toChunk(pos[2]) === cz)
            .map((spec) => ({ spec, loot: [] })),
        ...over,
      }) as unknown as CitySite;

    // The car parks high in the air here, so nothing the generator built is under it.
    it('takes no furniture for the floor of a car in the air', () => {
      const def = [...registry.furniture.values()].find((piece) => !(piece.corpse || piece.door))!;
      const up = floor + 40;
      const car1 = { ...car0, position: [car0.position[0], up * scale.blockSize, car0.position[2]] as Vec3 };
      const under: Vec3 = [Math.floor(x), up - 1, Math.floor(z)];
      const site = bare({ vehicles: [car1] }, [{ type: def.id, pos: under, size: [...def.size] as Vec3, facing: 'n' }]);
      const space = new ScenarioRouteSpace(site);
      // Only the furniture is there.
      expect([space.blocked(...under), space.world.getBlock(...under)]).toEqual([true, 0]);
      expect(cityVehicleIssues(site, space)).toContainEqual([
        `.vehicles[${car0.placementKey}].position`,
        expect.any(String),
      ]);
    });

    const high = floor + 40;
    const parkedHigh = {
      ...car0,
      position: [car0.position[0], high * scale.blockSize, car0.position[2]] as [number, number, number],
    };
    const [door] = sideDoors;
    /** The issues the certificate finds with a car parked high, its side door open by hand or shut. */
    const found = (over: Partial<Stood>, open: boolean, ground = () => high * scale.blockSize) => {
      const site = bare({ ...over, vehicles: [open ? { ...parkedHigh, open: [door!] } : parkedHigh] });
      const space = new ScenarioRouteSpace(site);
      return cityVehicleIssues(site, {
        built: () => true,
        groundAt: ground,
        vehicleBoxes: (key) => space.vehicleBoxes(key),
      });
    };

    // The centre is in a pit 4 blocks under the car's floor, so only the floor under the member lifts it to the door.
    it('reports a car whose door, opened by hand, reaches a member of a horde the game lifts to its floor', () => {
      const [dx, , dz] = besideTheOpen(car0, door!);
      // A member released from well out beyond the door, so those released before it stand no nearer the car.
      const outward = Math.sign(dz - car0.position[2]);
      const member = releasedAbout(60).findIndex(([mx, , mz]) => mz * outward <= -4 && Math.abs(mx) < 1.5);
      expect(member).toBeGreaterThan(-1);
      const there = hordeWithMemberAt(
        [dx, high * scale.blockSize, dz],
        member,
        (high - 4) * scale.blockSize,
      ) as Partial<Stood>;
      const centre = there.hordeSpawns![0]!.pos[2] * scale.blockSize;
      const ground = (_xm = 0, zm = 0) => (Math.abs(zm - centre) < 0.75 ? high - 4 : high) * scale.blockSize;
      expect(found(there, false, ground)).toEqual([]);
      expect(found(there, true, ground)).not.toEqual([]);
    });

    it('reports a car whose door, opened by hand, reaches into another car standing clear of it shut', () => {
      const [, , doorZ] = besideTheOpen(car0, door!);
      const { z0, z1 } = parkedOutline(registry, parkedHigh);
      const side = Math.sign(doorZ - parkedHigh.position[2]);
      // Their reserved outlines are a hand's width apart, which the door swings well past.
      const gap = (z1 - z0 + 0.1) * side;
      const other = {
        ...parkedHigh,
        placementKey: 'wreck.other',
        position: [parkedHigh.position[0], parkedHigh.position[1], parkedHigh.position[2] + gap] as Vec3,
      };
      const issues = (open: boolean) => {
        const vehicles = [open ? { ...parkedHigh, open: [door!] } : parkedHigh, other];
        const site = bare({ vehicles });
        const space = new ScenarioRouteSpace(site);
        return cityVehicleIssues(site, {
          built: () => true,
          groundAt,
          vehicleBoxes: (key) => space.vehicleBoxes(key),
        });
      };
      expect(issues(false)).toEqual([]);
      expect(issues(true)).not.toEqual([]);
    });

    it('takes two cars whose boxes only touch as clear of each other, and not two that share room', () => {
      const apart = {
        ...car0,
        placementKey: 'wreck.other',
        position: [car0.position[0], car0.position[1], car0.position[2] + 6] as Vec3,
      };
      // A cube a metre across for each, the second's `from` metres along from the first's.
      const cubes = (from: number) => ({
        ...floored,
        vehicleBoxes: (key: string) => {
          const [west, under, north] = car0.position;
          const at = north + (key === apart.placementKey ? from : 0);
          return [{ min: [west, under, at] as Vec3, max: [west + 1, under + 1, at + 1] as Vec3 }];
        },
      });
      const two: Stood = { ...clear, vehicles: [car0, apart] };
      expect(cityVehicleIssues(two, cubes(1))).toEqual([]);
      expect(cityVehicleIssues(two, cubes(0.99))).not.toEqual([]);
    });

    it('reports a car whose door, opened by hand, reaches out of the city', () => {
      const { x0, z0, x1, z1 } = parkedOutline(registry, parkedHigh);
      const [west, north, east, south] = [x0, z0, x1, z1].map((value) => value / scale.blockSize) as [
        number,
        number,
        number,
        number,
      ];
      const bounds = { x0: west, z0: north, x1: east, z1: south };
      expect(found({ bounds }, false)).toEqual([]);
      expect(found({ bounds }, true)).not.toEqual([]);
    });

    it('reports a car whose door, opened by hand, reaches into a wall', () => {
      const { z0, z1 } = parkedOutline(registry, parkedHigh);
      const sides = [Math.floor(z0 / scale.blockSize) - 1, Math.ceil(z1 / scale.blockSize)];
      const placements = sides.map((wz) => wallAt([Math.floor(x) - 8, high, wz], 16));
      expect(found({ placements }, false)).toEqual([]);
      expect(found({ placements }, true)).not.toEqual([]);
    });

    it('reports a car whose door, opened by hand, reaches someone who starts there', () => {
      const [dx, , dz] = besideTheOpen(car0, door!);
      const there = { pos: [dx, high * scale.blockSize, dz] as Vec3, yaw: 0 };
      expect(found({ spawn: there }, false)).toEqual([]);
      expect(found({ spawn: there }, true)).not.toEqual([]);
    });
  });

  it('opens the first of two doors that would strike each other, and keeps the other shut', () => {
    /**
     * A key whose wreck stands a side door open on the side of +z (1) or -z (-1), and that door with where its middle
     * is along the car. `along` asks for a door level with another's.
     */
    const openedToward = (side: 1 | -1, from: number, along?: number) => {
      for (let at = from; at < 200; at++) {
        const placement = placed(car.id, 0, { placementKey: `wreck.${at}`, state: states[0]!.id });
        const runtime = session();
        park(runtime, [placement]);
        const [[id]] = [...runtime.inventory.vehicles.records] as unknown as [[number]];
        for (const door of openOf(runtime).filter((fittingId) => sideDoors.has(fittingId))) {
          const [box] = vehiclePartBoxesAt(registry, runtime.inventory.vehicles, scale.blockSize, {
            vehicleId: id,
            fittingId: door,
            clock: 0,
          });
          const middle = (box!.min[0] + box!.max[0]) / 2;
          const level = along === undefined || Math.abs(middle - along) < scale.blockSize;
          if (level && Math.sign(box!.min[2] + box!.max[2] - 2 * placement.position[2]) === side) {
            return { placement, door, middle };
          }
        }
      }
      throw new Error('No key stands a side door open on the side asked for');
    };
    const one = openedToward(1, 0);
    // Another placement than the first, so the two are two cars.
    const other = openedToward(-1, Number(one.placement.placementKey.split('.')[1]) + 1, one.middle);
    const isOpen = (runtime: Runtime, { placement, door }: typeof one) => {
      const id = runtime.inventory.vehicles.idForPlacementKey(placement.placementKey)!;
      return runtime.inventory.vehicles
        .get(id)!
        .fittings.some((fitting) => fitting.id === door && Boolean(fitting.open));
    };
    // How far apart the two cars stand, from too close for either door to far enough for both.
    const gaps = Array.from({ length: 12 }, (_, at) => 4.5 + at / 2);
    const contested = gaps.filter((gap) => {
      const across = {
        ...other,
        placement: {
          ...other.placement,
          position: [one.placement.position[0], one.placement.position[1], alongside(gap).position[2]] as [
            number,
            number,
            number,
          ],
        },
      };
      const [first, second] = [session(), session()];
      park(first, [one.placement, across.placement]);
      park(second, [across.placement, one.placement]);
      const opened = [isOpen(first, one), isOpen(first, across), isOpen(second, across), isOpen(second, one)];
      return opened.join() === 'true,false,true,false';
    });
    expect(contested).not.toEqual([]);
  });

  it.each([
    ['shut by a wall', () => true],
    ['standing open', () => false],
  ])('shades a wreck as the session stands it, %s', (_name, walls) => {
    const key = keyWhere(car, ({ open }) => open.length > 0);
    const vehicles = [placed(car.id, 0, { placementKey: key, state: states[0]!.id })];
    const site = { blockSize: scale.blockSize, seed, walls, groundAt };
    const resolved = resolveLayoutVehicles(registry, vehicles, site);
    const runtime = session();
    registerLayoutVehicles(runtime.inventory, resolved.vehicles);
    const [[id]] = [...runtime.inventory.vehicles.records] as unknown as [[number]];
    const boxes = projectBuild(registry, runtime.inventory.vehicles, scale.blockSize, id).flatMap(blockingBoxes);
    const bound = (pick: (values: number[]) => number, corner: 'min' | 'max') =>
      [0, 1, 2].map((axis) => pick(boxes.map((box) => box[corner][axis]!)) / scale.blockSize);
    expect(resolved.skyBoxes).toEqual([
      {
        min: bound((values) => Math.min(...values), 'min').map(Math.floor),
        max: bound((values) => Math.max(...values), 'max').map(Math.ceil),
      },
    ]);
  });

  it('gives like cars a template parks side by side their own wrecks, the same for the same world', async () => {
    const [width, height, depth] = parkedRoom(registry, { blueprint: car.id, facing: 'e' }, scale.blockSize).size;
    const template = compileTemplate(registry, {
      id: 'fixture_pair',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [2 * width + 1, height, depth],
      palette: { '.': 'air', V: { vehicle: { blueprint: car.id, facing: 'e', state: states[0]!.id } } },
      layers: Array.from({ length: height }, () =>
        Array.from({ length: depth }, () => `${'V'.repeat(width)}.${'V'.repeat(width)}`),
      ),
    });
    const vehicles = placedVehicles({
      template,
      origin: [spawn[0] + 2, floor, spawn[2] + 2].map(Math.floor) as Vec3,
      turn: 0,
    });
    const parkedWith = (worldSeed: number) => {
      const inventory = new Inventory(registry, undefined, new BlockEntities(registry, worldSeed));
      park({ inventory }, vehicles);
      // Uids follow the order of parking, which is the same here, so two builds compare whole.
      return builds({ inventory }).map(({ fittings }) =>
        fittings.map(({ id, open, item }) => ({ id, open, condition: item.condition })),
      );
    };
    const [first, second] = parkedWith(seed);
    expect(second).not.toEqual(first);
    expect(parkedWith(seed)).toEqual([first, second]);
    expect(parkedWith(seed + 1)).not.toEqual([first, second]);

    const runtime = session();
    park(runtime, vehicles);
    const resumed = await resume(runtime);
    park(resumed, vehicles);
    expect(builds(resumed)).toEqual(builds(runtime));
  });

  it('gives a car a template parks the battery charge its mark says', () => {
    const [width, height, depth] = parkedRoom(registry, { blueprint: car.id, facing: 'e' }, scale.blockSize).size;
    const [battery] = fittingsWith(car, 'battery');
    const template = compileTemplate(registry, {
      id: 'fixture_charged',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [width, height, depth],
      palette: { V: { vehicle: { blueprint: car.id, facing: 'e', charge: { [battery!.id]: 0.25 } } } },
      layers: Array.from({ length: height }, () => Array.from({ length: depth }, () => 'V'.repeat(width))),
    });
    const inventory = new Inventory(registry, undefined, new BlockEntities(registry, seed));
    park({ inventory }, placedVehicles({ template, origin: spawn.map(Math.floor) as Vec3, turn: 0 }));

    const held = builds({ inventory })
      .flatMap((build) => batteriesOf(registry, build))
      .map(({ item }) => batteryEnergy(registry, item));
    expect(held).toEqual([Math.floor(0.25 * batteryCapacityMicrojoules(registry, battery!.part)!)]);
  });

  /** Every way in stands open; the gearbox always goes, which moves nothing and leaves the wheels to the placement. */
  const ajar = fixtureState({ entry: { gone: 0, standsOpen: 1 }, transmission: { gone: 1 } }, ['transmission']);

  /** Parks one vehicle in that state, in content of the test's own, and says what that content refuses of the two. */
  const parkAjar = (vehicle: LayoutVehicle, { blueprints = registry.vehicleBlueprints, ground = groundAt } = {}) => {
    const content = {
      ...registry,
      vehicleBlueprints: blueprints,
      vehicleStates: new Map([[ajar.id, ajar]]),
    } as Registry;
    const parkedIn = { ...vehicle, state: ajar.id };
    const refused = [
      ...vehicleContentIssues(content).filter(({ section }) => section === 'vehicleStates'),
      ...parkedVehicleIssues(content, [parkedIn]),
    ];
    const runtime = { inventory: new Inventory(content, undefined, new BlockEntities(content, seed)) };
    parkVehicles(runtime.inventory, [parkedIn], scale.blockSize, { groundAt: ground });
    return { runtime, open: openOf(runtime), refused };
  };

  it.each([
    ['ground', groundAt],
    ['a raised floor over ground far below', () => (floor - 4) * scale.blockSize],
  ])('keeps shut a part that would reach under %s, and stands on one opened by hand', (_name, ground) => {
    const carrier = blueprintOf('apc');
    const rolling = fittingsWith(carrier, 'wheel').map(({ id }) => id);
    const openIn = (removed: string[], open: string[] = []) =>
      parkAjar(placed(carrier.id, 0, { removed, open }), { ground });
    const { open: standing, refused } = openIn([]);
    expect(refused).toEqual([]);
    const lying = openIn(rolling);
    const ramp = standing.filter((id) => !lying.open.includes(id));
    expect(ramp).not.toEqual([]);
    expect(extent(lying.runtime, floor).bottom).toBeGreaterThan(-0.02);

    const byHand = openIn(rolling, ramp);
    expect(byHand.open).toEqual(expect.arrayContaining(ramp));
    expect(extent(byHand.runtime, floor).bottom).toBeGreaterThan(-0.02);
  });

  it('keeps shut a part that rides on one its state opened', () => {
    const [rider, carrier] = ['front_door_near', 'front_door_far'];
    const ridden = {
      ...car,
      fittings: car.fittings.map((fitting) =>
        fitting.id === rider ? { ...fitting, supportedBy: [carrier!] } : fitting,
      ),
    };
    const own = parkAjar(placed(car.id, 0)).open;
    expect(own).toEqual(expect.arrayContaining([rider, carrier]));
    const { open: riding, refused } = parkAjar(placed(car.id, 0), {
      blueprints: new Map(registry.vehicleBlueprints).set(car.id, ridden),
    });
    expect(refused).toEqual([]);
    expect(riding).toContain(carrier);
    expect(riding).not.toContain(rider);
  });

  it('is what the player left it after a save, a load and parking it again', async () => {
    const [, ground] = ORIGIN;
    const game = carGame(car.id);
    const gameSeed = game.inventory.entities.seed!;
    // A key whose wreck keeps its wheels and stands something open, in the driven game's own world.
    const key = Array.from({ length: 200 }, (_, at) => `wreck.${at}`).find((placementKey) => {
      const { open, removed } = drawVehicleState(
        registry,
        { state: states[0]!, blueprint: car, placementKey, hand: {} },
        gameSeed,
      );
      return open.length > 0 && wheelsOf(car).every((part) => !removed.includes(part));
    })!;
    expect(key).toBeDefined();
    const wreck: LayoutVehicle = {
      blueprint: car.id,
      placementKey: key,
      facing: 'n',
      // Alongside the car the game parks, within the player's reach without standing over their tools.
      position: [ORIGIN[0] - 6, ground, ORIGIN[2] - 5].map((value) => value * scale.blockSize) as [
        number,
        number,
        number,
      ],
      state: states[0]!.id,
    };
    // The driven game's own ground, on which a wall all about keeps every part shut and nothing else does.
    const onItsGround = { groundAt: () => ground * scale.blockSize };
    const walled = { ...onItsGround, walls: () => true };
    park(game, [wreck], walled);
    const id = game.inventory.vehicles.idForPlacementKey(key)!;
    const fitted = () => game.inventory.vehicles.get(id)!.fittings;
    const clear = carGame(car.id);
    park(clear, [wreck], onItsGround);
    const clearId = clear.inventory.vehicles.idForPlacementKey(key)!;
    expect(clear.inventory.vehicles.get(clearId)!.fittings.filter(({ open }) => open)).not.toEqual([]);
    // The first wheel the player can work on from where the car game stands them.
    const wheel = wheelsOf(car).find((tried) => {
      try {
        takeOff({ ...game, id }, [tried]);
        return true;
      } catch {
        return false;
      }
    })!;
    expect(wheel).toBeDefined();
    expect(fitted().map((fitting) => fitting.id)).not.toContain(wheel);
    expect(fitted().filter(({ open }) => open)).toEqual([]);
    const left = game.inventory.vehicles.get(id);

    const saved = await decodeSave(await encodeFixture(game.capture()), { version: formatVersion, contentLookup });
    const resumed = carGame(car.id, undefined, { restore: saved.snapshot });
    expect(resumed.inventory.vehicles.get(id)).toEqual(left);
    // With the wall gone it is the saved answer alone that keeps the parts shut.
    park(resumed, [wreck], onItsGround);
    expect(resumed.inventory.vehicles.get(id)).toEqual(left);
  });
});

describe('the reach of a swing', () => {
  const corners: [number, number, number][] = [
    [0, 0, 0],
    [0.2, 0, 0],
    [0, 0.1, 0.2],
  ];
  const slide = { kind: 'slide' as const, direction: [1, 0, 0] as [number, number, number], travel: 3, share: 0.5 };
  const hinge = {
    kind: 'hinge' as const,
    axis: { from: [0, -4, 0] as [number, number, number], to: [0, -4, 1] as [number, number, number] },
    angle: 120,
    share: 0.5,
  };
  const farthest = (motion: Motion): number =>
    Math.max(
      ...Array.from({ length: 101 }, (_, at) => at / 100).flatMap((clock) =>
        corners.map((point) => Math.hypot(...posePoint(motion, point, clock).map((v, axis) => v - point[axis]!))),
      ),
    );

  it('adds up the arcs of hinges about one axis', () => {
    const motion: Motion = {
      stages: Array.from({ length: 4 }, () => ({ ...hinge, angle: 180, share: 0.25 })),
      stops: [],
    };
    // How far the outermost corner is from the axis, which runs along z.
    const radius = Math.max(...corners.map(([x, y]) => Math.hypot(x, y - hinge.axis.from[1])));
    expect(sweepReach(motion, corners)).toBeCloseTo(4 * Math.PI * radius);
    expect(sweepReach(motion, corners)).toBeGreaterThanOrEqual(farthest(motion));
  });

  it.each([
    ['a long slide', { stages: [{ ...slide, share: 1 }] }],
    // As long as content lets a direction be.
    [
      'a slide along a direction a little over unit length',
      { stages: [{ ...slide, direction: [1 + 1e-6, 0, 0] as [number, number, number], share: 1 }] },
    ],
    ['a hinge far from the leaf', { stages: [{ ...hinge, share: 1 }] }],
    ['a slide and then that hinge', { stages: [slide, hinge] }],
  ])('bounds %s', (_name, { stages }) => {
    const motion: Motion = { stages, stops: [] };
    expect(sweepReach(motion, corners)).toBeGreaterThanOrEqual(farthest(motion));
  });
});

describe('what may be parked', () => {
  const issues = (vehicle: Parameters<typeof parkedVehicleIssues>[1][number]) =>
    parkedVehicleIssues(registry, [vehicle]).map(([, path]) => path);

  it('refuses a blueprint that is no whole vehicle, however much its state would take', () => {
    const half = [...registry.vehicleBlueprints.values()].find((blueprint) => wheelsOf(blueprint).length === 0)!;
    expect(issues({ blueprint: half.id, placementKey: 'probe' })).toContain('.blueprint');
  });

  it('refuses a blueprint with no place for a battery, which could never be started', () => {
    const batteries = new Set(fittingsWith(car, 'battery').map(({ id }) => id));
    const without = { ...car, fittings: car.fittings.filter(({ id }) => !batteries.has(id)) };
    const content = {
      ...registry,
      vehicleBlueprints: new Map(registry.vehicleBlueprints).set(car.id, without),
    } as Registry;
    const paths = (from: Registry) =>
      parkedVehicleIssues(from, [{ blueprint: car.id, placementKey: 'probe' }]).map(([, path]) => path);
    expect([paths(registry), paths(content)]).toEqual([[], ['.blueprint']]);
  });

  it('refuses stock that is craft escrow or more than one stack', () => {
    const escrow = [...registry.items.values()].find(({ workInProgress }) => workInProgress)!;
    const single = [...registry.items.values()].find(({ stack, workInProgress }) => !(stack || workInProgress))!;
    const stocked = (item: string, count = 1) =>
      issues({
        blueprint: 'light_tactical_vehicle',
        placementKey: 'probe',
        stock: { [BED_SPACE]: [{ item, count }] },
      });
    expect(stocked(single.id)).toEqual([]);
    expect(stocked(single.id, 2)).toContain(`.stock.${BED_SPACE}`);
    expect(stocked(escrow.id)).toContain(`.stock.${BED_SPACE}`);
  });

  it('refuses stock on a part the state could take with what it rests on', () => {
    const state = fixtureState({ structure: { gone: 0.01 } }, ['structure']);
    const parked = { blueprint: 'light_tactical_vehicle', placementKey: 'probe' };
    const [item] = registry.items.keys();
    const stock = { [BED_SPACE]: [{ item: item! }] };
    const path = `.stock.${BED_SPACE}`;
    expect(issuesWith(state, parked)).not.toContain(path);
    expect(issuesWith(state, { ...parked, stock })).toContain(path);
    expect(issuesWith(state, { ...parked, stock, wear: { [BED_SPACE]: 0.5 } })).not.toContain(path);
  });

  it('refuses a state whose takings the placement keeps by hand', () => {
    const must = car.fittings.filter(({ part }) => roleOf(part).capabilities.some((c) => NEEDED_TO_DRIVE.includes(c)));
    const wear = Object.fromEntries(must.map(({ id }) => [id, 0.5]));
    expect(issues({ blueprint: car.id, placementKey: 'probe', state: states[0]!.id, wear })).toContain('.state');
    // One gone by hand does not stand for a group that goes together.
    const [one, ...rest] = wheelsOf(car);
    const kept = Object.fromEntries(must.map(({ id }) => [id, 0.5]).filter(([id]) => id !== one));
    expect(rest).not.toEqual([]);
    const together = fixtureState({ wheel: { gone: 0.01, together: true } }, ['wheel']);
    expect(issuesWith(together, { blueprint: car.id, placementKey: 'probe', removed: [one!], wear: kept })).toContain(
      '.state',
    );
  });

  it('refuses a state whose takings could leave no build, unless the placement holds what the build needs', () => {
    const state = fixtureState({ wheel: { gone: 0.01, together: true }, structure: { gone: 0.01 } }, ['wheel']);
    const parked = { blueprint: car.id, placementKey: 'probe' };
    expect(issuesWith(state, parked)).toContain('.state');
    const wear = Object.fromEntries(fittingsWith(car, 'structure').map(({ id }) => [id, 0.5]));
    expect(issuesWith(state, { ...parked, wear })).toEqual([]);
  });

  it.each(['flat', 'most'] as const)('refuses a battery share %s outside none to all, as a fuel share', (share) => {
    const accepts = (value: number) =>
      safeParse(VehicleStateSchema, { ...states[0]!, battery: { ...states[0]!.battery, [share]: value } }).success;
    expect([accepts(0), accepts(1), accepts(-0.1), accepts(1.1)]).toEqual([true, true, false, false]);
  });

  it('refuses a state that must take a group it can never take', () => {
    const refused = (gone: number) => {
      const state = fixtureState({ wheel: { gone, together: true } }, ['wheel']);
      return vehicleContentIssues({ ...registry, vehicleStates: new Map([[state.id, state]]) } as Registry)
        .filter(({ section }) => section === 'vehicleStates')
        .map(({ path }) => path);
    };
    expect(refused(0)).toEqual(['.mustTake']);
    expect(refused(0.01)).toEqual([]);
  });

  it('refuses a build whose saved shut parts its blueprint does not name', () => {
    const { inventory } = session();
    const spec = { blueprint: car.id, placementKey: 'probe', origin: spawn, facing: 'n' as const };
    expect(() => inventory.factoryVehicle(spec, { firstUid: 1, shut: ['no_such_fitting'] })).toThrow();
  });

  it('takes what rests on a part removed by hand with it, on a vehicle with a state alone', () => {
    const engine = car.fittings.find(({ part }) => roleOf(part).engine)!;
    const resting = car.fittings.find(({ supportedBy }) => supportedBy.includes(engine.id))!;
    const parked = { blueprint: car.id, placementKey: 'probe', removed: [engine.id] };
    expect(issues(parked)).toContain('.removed');
    expect(issues({ ...parked, state: states[0]!.id })).toEqual([]);
    expect(issues({ ...parked, state: states[0]!.id, wear: { [resting.id]: 0.5 } })).not.toEqual([]);
    const runtime = session();
    park(runtime, [placed(car.id, 0, { removed: [engine.id], state: states[0]!.id })]);
    expect(builds(runtime)[0]!.fittings.map(({ id }) => id)).not.toContain(resting.id);
  });
});
