// A wreck is a whole vehicle with parts missing, drawn from its placement's state
// (`packages/deadvox/docs/vehicles.md`, "Wrecks").

import type { Registry } from '@skelly/engine/content';
import { parkedVehicleIssues } from '@skelly/engine/internal/core/parkedVehicles.ts';
import { blockingBoxes, projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { drawVehicleState, type HandSet } from '@skelly/engine/internal/core/vehicleState.ts';
import { registerLayoutVehicles } from '@skelly/engine/internal/game/layoutVehicles.ts';
import { decodeSave } from '@skelly/engine/save';
import { starterRefusal } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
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
import { ORIGIN } from './vehicleDriveReplaySupport.ts';
import { carGame, takeOff } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

type Blueprint = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
type Placement = Parameters<typeof registerLayoutVehicles>[1][number];

const spawn: [number, number, number] = [
  fixtureActorColumn[0] * 16 + 8.5,
  (scale.maxCy - 1) * 16 + 1.0001,
  fixtureActorColumn[1] * 16 + 8.5,
];
const floor = Math.floor(spawn[1]);
const STARTER = 'starter_motor';
const states = [...registry.vehicleStates.values()];
const whole = [...registry.vehicleBlueprints.values()].filter(
  ({ id }) => parkedVehicleIssues(registry, [{ blueprint: id, placementKey: 'probe' }]).length === 0,
);
const keys = Array.from({ length: 60 }, (_, at) => `wreck.${at}`);

const drawn = (blueprint: Blueprint, placementKey: string, state = states[0]!, hand: HandSet = {}) =>
  drawVehicleState(registry, { state, blueprint, placementKey, hand }, seed);

const roleOf = (part: string) => registry.items.get(part)!.vehicle!;
const wheelsOf = ({ fittings }: Blueprint): string[] =>
  fittings.filter(({ part }) => roleOf(part).capabilities.includes('wheel')).map(({ id }) => id);

/** A state of a test's own, differing from a shipped one in what it takes. */
const fixtureState = (groups: (typeof states)[number]['groups'], mustTake: string[]) => ({
  ...states[0]!,
  id: 'fixture_state',
  groups,
  mustTake,
});

const issuesWith = (
  state: (typeof states)[number],
  vehicle: Parameters<typeof parkedVehicleIssues>[1][number],
): string[] => {
  const content = { ...registry, vehicleStates: new Map([[state.id, state]]) } as Registry;
  return parkedVehicleIssues(content, [{ ...vehicle, state: state.id }]).map(([, path]) => path);
};

const register = (runtime: Runtime, placements: Placement[]): void =>
  registerLayoutVehicles(runtime.inventory, placements, scale.blockSize);

/** A placement `at` blocks east of the spawn, standing on the floor. */
const placed = (blueprint: string, at: number, rest: Partial<Placement> = {}): Placement => ({
  blueprint,
  placementKey: `wreck.${at}`,
  facing: 'n',
  position: [spawn[0] + at, floor, spawn[2] + 2].map((value) => value * scale.blockSize) as [number, number, number],
  ...rest,
});

const session = (): Runtime => {
  const runtime = createRuntime(undefined, false, undefined, { spawn });
  for (let dx = -12; dx <= 12; dx++) {
    for (let dz = -12; dz <= 12; dz++) {
      runtime.world.setBlock(Math.floor(spawn[0]) + dx, floor - 1, Math.floor(spawn[2]) + dz, blockId('planks'));
    }
  }
  return runtime;
};

const resume = async (runtime: Runtime): Promise<Runtime> =>
  createRuntime(
    (await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup })).snapshot,
  );

const builds = (runtime: Runtime) => [...runtime.inventory.vehicles.records].map(([, vehicle]) => vehicle);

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

describe('the draw of a wreck', () => {
  it("leaves every other part's number as it was when a blueprint gains a part", () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const mirror = car.fittings.find(({ part }) => roleOf(part).group === 'mirror')!;
    const grown = { ...car, fittings: [{ ...mirror, id: 'added_mirror' }, ...car.fittings] };
    for (const key of keys) {
      const before = drawn(car, key);
      const after = drawn(grown, key);
      const others = (ids: readonly string[]) => ids.filter((id) => id !== 'added_mirror');
      const wear = Object.fromEntries(Object.entries(after.wear).filter(([id]) => id !== 'added_mirror'));
      expect({ ...after, removed: others(after.removed), open: others(after.open), wear }).toEqual(before);
    }
  });

  it('leaves no part resting on one that is gone, in any state on any whole blueprint', () => {
    const hanging = states.flatMap((state) =>
      whole.flatMap((blueprint) =>
        keys.flatMap((key) => {
          const gone = new Set(drawn(blueprint, key, state).removed);
          return blueprint.fittings
            .filter(({ id, supportedBy }) => !gone.has(id) && supportedBy.some((support) => gone.has(support)))
            .map(({ id }) => `${state.id} ${blueprint.id} ${key} ${id}`);
        }),
      ),
    );
    expect(whole).not.toEqual([]);
    expect(hanging).toEqual([]);
  });

  it('takes the rest of the wheels when the placement takes one, so the wreck cannot be driven off', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const [one] = wheelsOf(car);
    const state = fixtureState({ wheel: { gone: 0, together: true } }, ['wheel']);
    const tank = car.fittings.find(({ part }) => roleOf(part).capabilities.includes('fuel'))!;
    const { capacityMicrolitres } = registry.items.get(tank.part)!.vessel!;
    const fuel = car.fittings.map(({ part }) => roleOf(part).engine?.fuel).find((found) => found !== undefined)!;
    const { removed } = drawn(car, 'wreck.0', state, { removed: [one!] });
    const runtime = session();
    register(runtime, [
      placed(car.id, 0, {
        removed: [...removed],
        liquids: { [tank.id]: { liquid: fuel, volumeMicrolitres: capacityMicrolitres } },
      }),
    ]);
    expect(starterRefusal(registry, builds(runtime)[0]!)).toBeDefined();
  });

  it('takes a part named like a group by itself', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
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

  it('leaves each part its placement names by hand as the placement has it', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const wheels = wheelsOf(car);
    const hand = {
      wear: { [STARTER]: 0.25 },
      open: [car.fittings.find(({ part }) => roleOf(part).opening)!.id],
      removed: wheels,
    };
    for (const state of states) {
      for (const key of keys) {
        const wreck = drawn(car, key, state, hand);
        expect(wreck.wear[STARTER]).toBe(0.25);
        expect(wreck.removed).not.toContain(STARTER);
        expect(wreck.open).toContain(hand.open[0]);
        expect(wreck.removed).not.toContain(hand.open[0]);
        expect(wreck.removed).toEqual(expect.arrayContaining(wheels));
      }
    }
  });
});

describe('a wreck in the world', () => {
  const yard = () => whole.map(({ id }, at) => placed(id, at * 20, { state: states[at % states.length]!.id }));

  it('is the same wreck in another session and after a save and a load, and its save holds no part list', async () => {
    const one = session();
    const two = session();
    registerLayoutVehicles(one.inventory, yard(), scale.blockSize);
    registerLayoutVehicles(two.inventory, yard(), scale.blockSize);
    expect(builds(two)).toEqual(builds(one));
    for (const { vehicle } of capture(one).world.vehicles.instances) {
      expect(vehicle).not.toHaveProperty('fittings');
    }
    const resumed = await resume(one);
    expect(builds(resumed)).toEqual(builds(one));
  });

  it('lies, made without its wheels, as low as a car whose wheels the player took off', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const made = session();
    registerLayoutVehicles(made.inventory, [placed(car.id, 0, { removed: wheelsOf(car) })], scale.blockSize);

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

  it('keeps shut a part its state stood open where there is no room for it, also after a load', async () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const state = states[0]!;
    const at = Array.from({ length: 200 }, (_, index) => index).find(
      (index) => drawn(car, `wreck.${index}`, state).open.length > 0,
    )!;
    const placement = placed(car.id, 0, { placementKey: `wreck.${at}`, state: state.id });
    const openOf = (runtime: Runtime) =>
      builds(runtime)[0]!
        .fittings.filter(({ open }) => open)
        .map(({ id }) => id);

    const clear = session();
    registerLayoutVehicles(clear.inventory, [placement], scale.blockSize);
    expect(openOf(clear)).not.toEqual([]);

    const walled = session();
    registerLayoutVehicles(walled.inventory, [placement], scale.blockSize, () => true);
    expect(openOf(walled)).toEqual([]);
    expect(capture(walled).world.vehicles.instances[0]!.vehicle).not.toHaveProperty('fittings');
    expect(openOf(await resume(walled))).toEqual([]);
  });

  it('keeps shut a side door a state stood open against the car parked beside it', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const state = states[0]!;
    const sideDoors = (ids: readonly string[]) => ids.filter((id) => id.includes('_door_'));
    const at = Array.from({ length: 200 }, (_, index) => index).find(
      (index) => sideDoors(drawn(car, `wreck.${index}`, state).open).length > 0,
    )!;
    const placement = placed(car.id, 0, { placementKey: `wreck.${at}`, state: state.id });
    const runtime = session();
    registerLayoutVehicles(
      runtime.inventory,
      // A car's width and a little over to each side, so a door has nowhere to go.
      [placement, placed(car.id, -5), placed(car.id, 5)],
      scale.blockSize,
    );
    const open = builds(runtime)[0]!
      .fittings.filter((fitting) => fitting.open)
      .map(({ id }) => id);
    expect(sideDoors(open)).toEqual([]);
  });
});

describe('what may be parked', () => {
  const issues = (vehicle: Parameters<typeof parkedVehicleIssues>[1][number]) =>
    parkedVehicleIssues(registry, [vehicle]).map(([, path]) => path);

  it('refuses a blueprint that is no whole vehicle, however much its state would take', () => {
    const half = [...registry.vehicleBlueprints.values()].find((blueprint) => wheelsOf(blueprint).length === 0)!;
    expect(issues({ blueprint: half.id, placementKey: 'probe' })).toContain('.blueprint');
  });

  it('refuses a state whose takings the placement keeps by hand', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const must = car.fittings.filter(({ part }) =>
      roleOf(part).capabilities.some((c) => ['wheel', 'power', 'transmission'].includes(c)),
    );
    const wear = Object.fromEntries(must.map(({ id }) => [id, 0.5]));
    expect(issues({ blueprint: car.id, placementKey: 'probe', state: states[0]!.id, wear })).toContain('.state');
    // One gone by hand does not stand for a group that goes together.
    const [one, ...rest] = wheelsOf(car);
    const kept = Object.fromEntries(must.map(({ id }) => [id, 0.5]).filter(([id]) => id !== one));
    expect(rest).not.toEqual([]);
    const together = fixtureState({ wheel: { gone: 0, together: true } }, ['wheel']);
    expect(issuesWith(together, { blueprint: car.id, placementKey: 'probe', removed: [one!], wear: kept })).toContain(
      '.state',
    );
  });

  it('refuses a state whose takings could leave no build, unless the placement holds what the build needs', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const state = fixtureState({ wheel: { gone: 0, together: true }, structure: { gone: 0.01 } }, ['wheel']);
    const parked = { blueprint: car.id, placementKey: 'probe' };
    expect(issuesWith(state, parked)).toContain('.state');
    const wear = Object.fromEntries(
      car.fittings.filter(({ part }) => roleOf(part).capabilities.includes('structure')).map(({ id }) => [id, 0.5]),
    );
    expect(issuesWith(state, { ...parked, wear })).toEqual([]);
  });

  it('takes what rests on a part removed by hand with it, on a vehicle with a state alone', () => {
    const car = registry.vehicleBlueprints.get('hatchback')!;
    const engine = car.fittings.find(({ part }) => roleOf(part).engine)!;
    const resting = car.fittings.find(({ supportedBy }) => supportedBy.includes(engine.id))!;
    const parked = { blueprint: car.id, placementKey: 'probe', removed: [engine.id] };
    expect(issues(parked)).toContain('.removed');
    expect(issues({ ...parked, state: states[0]!.id })).toEqual([]);
    expect(issues({ ...parked, state: states[0]!.id, wear: { [resting.id]: 0.5 } })).not.toEqual([]);
    const runtime = session();
    register(runtime, [placed(car.id, 0, { removed: [engine.id], state: states[0]!.id })]);
    const ids = builds(runtime)[0]!.fittings.map(({ id }) => id);
    expect(ids).not.toContain(resting.id);
  });
});
