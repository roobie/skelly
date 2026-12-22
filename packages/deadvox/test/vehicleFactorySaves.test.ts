// A session that saved and loaded cannot be told from one that never did: two sessions run the same steps, one is
// saved, encoded, decoded and restored part way, and both then run on.
import { foodMillisecondsAt } from '@skelly/engine/internal/core/food.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { replayStateFingerprint } from '@skelly/engine/internal/game/inputReplay.ts';
import { decodeSave } from '@skelly/engine/save';
import { CHUNK } from '@skelly/engine/world';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  advance,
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
} from './snapshotTestSupport.ts';

const spawn: [number, number, number] = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];
const TANK_MICROLITRES = 30_000_000;
/** Simulated seconds enough for a door's swing to come to rest. */
const SWING_SECONDS = 3;

/** A vehicle of the world, and the uids its factory build took. */
interface Parked {
  readonly id: number;
  readonly first: number;
  readonly next: number;
}

const park = (
  runtime: Runtime,
  blueprint: string,
  at: number,
  {
    absent = [],
    inputs = {},
  }: { absent?: readonly string[]; inputs?: Parameters<Runtime['inventory']['registerVehicle']>[2] } = {},
): Parked => {
  const { inventory } = runtime;
  const first = inventory.factory.next;
  const id = inventory.registerVehicle(
    { placementKey: `proof.${at}`, blueprint, origin: [spawn[0] + at, spawn[1], spawn[2] + 2], facing: 'n' },
    absent,
    inputs,
  );
  return { id, first, next: inventory.factory.next };
};

const fitted = (runtime: Runtime, vehicle: Parked, fittingId: string) => {
  const fitting = runtime.inventory.vehicles.get(vehicle.id)!.fittings.find(({ id }) => id === fittingId);
  if (!fitting) {
    throw new Error(`Missing fixture fitting ${fittingId}`);
  }
  return fitting;
};

const must = (refusal: string | undefined) => {
  if (refusal !== undefined) {
    throw new Error(refusal);
  }
};

const takeOff = (runtime: Runtime, vehicle: Parked, fittingId: string) => {
  const fitting = fitted(runtime, vehicle, fittingId);
  must(
    runtime.inventory.vehicleTransfer({
      kind: 'remove',
      vehicleId: vehicle.id,
      fittingId,
      itemUid: fitting.item.uid,
      placement: fitting,
      // Each vehicle drops on its own floor cell, since a cell's pile takes only so many wheels.
      output: {
        kind: 'pile',
        pos: [Math.floor(spawn[0]) - 3 + (vehicle.id % 7), Math.floor(spawn[1]), Math.floor(spawn[2]) - 2],
      },
    }),
  );
  return fitting;
};

const putOn = (runtime: Runtime, vehicle: Parked, fitting: ReturnType<typeof takeOff>, itemUid = fitting.item.uid) =>
  must(
    runtime.inventory.vehicleTransfer({
      kind: 'install',
      vehicleId: vehicle.id,
      fittingId: fitting.id,
      itemUid,
      placement: fitting,
    }),
  );

const swing = (runtime: Runtime, vehicle: Parked, fittingId: string, open: boolean) =>
  runtime.inventory.vehicles.swingOpen(registry, vehicle.id, { fittingId, open }, runtime.sim.time);

const build = () => {
  const runtime = createRuntime(undefined, false, undefined, { spawn });
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      runtime.world.setBlock(
        Math.floor(spawn[0]) + dx,
        Math.floor(spawn[1]) - 1,
        Math.floor(spawn[2]) + dz,
        blockId('planks'),
      );
    }
  }
  return runtime;
};

/** Runs `use` with the door the mid near locker is behind open, and shuts it again. */
const behindLocker = (runtime: Runtime, vehicle: Parked, use: () => void) => {
  const door = fitted(runtime, vehicle, 'locker_stowage_mid_near').behind!;
  runtime.inventory.vehicles.setOpen(registry, vehicle.id, door, true);
  use();
  runtime.inventory.vehicles.setOpen(registry, vehicle.id, door, false);
};

/** The reach a fixture's transfers need, which is the session's to judge and not what this file tests. */
const reachAll = (runtime: Runtime) => {
  runtime.inventory.canReach = () => true;
  runtime.inventory.canReachVehicle = () => true;
};

const stage = (runtime: Runtime) => {
  reachAll(runtime);
  // An alternator sits early in the blueprint, so every uid after it moves if it is not left out the same way.
  const [starter, tank] = ['starter_motor', 'fuel_tank'] as const;
  const kit = park(runtime, 'cab_over_field_car', 0, {
    absent: ['alternator'],
    inputs: {
      wear: { [starter]: 0.3 },
      liquids: { [tank]: { liquid: 'gasoline', volumeMicrolitres: TANK_MICROLITRES } },
      open: ['rear_door'],
    },
  });
  const donor = park(runtime, 'hatchback', 8);
  const taker = park(runtime, 'hatchback', 16);
  const looted = park(runtime, 'fire_engine', 24);
  const refitted = park(runtime, 'hatchback', 32);
  const opened = park(runtime, 'hatchback', 40);
  const swinging = park(runtime, 'hatchback', 48);
  const sat = park(runtime, 'hatchback', 56);

  const nearWheel = takeOff(runtime, donor, 'front_wheel_near');
  const farWheel = takeOff(runtime, taker, 'front_wheel_near');
  putOn(runtime, donor, nearWheel, farWheel.item.uid);
  putOn(runtime, taker, farWheel, nearWheel.item.uid);

  const locker = fitted(runtime, looted, 'locker_stowage_mid_near').item;
  // The one-handed tool of the two the hooks hold.
  const tool = locker.pockets!.flat().find(({ item }) => item.type === 'crowbar')!.item;
  const flashlight = runtime.inventory.hands.left!;
  must(
    runtime.inventory.move(flashlight, { kind: 'pile', pos: runtime.session.reach().feet }).ok ? undefined : 'light',
  );
  behindLocker(runtime, looted, () =>
    must(runtime.inventory.move(tool, { kind: 'hand', side: 'left' }).ok ? undefined : 'tool'),
  );

  putOn(runtime, refitted, takeOff(runtime, refitted, 'front_wheel_near'));

  swing(runtime, opened, 'front_door_near', true);
  advance(runtime, 60 * SWING_SECONDS);
  swing(runtime, swinging, 'front_door_near', true);
  runtime.session.seat.sit(sat.id);

  return { kit, donor, taker, looted, refitted, opened, swinging, sat, tool: tool.uid };
};
type World = ReturnType<typeof stage>;

/** The further steps, each touching what its case set up. */
const carryOn = (runtime: Runtime, world: World) => {
  reachAll(runtime);
  swing(runtime, world.kit, 'rear_door', false);
  const donated = takeOff(runtime, world.donor, 'front_wheel_near');
  const taken = takeOff(runtime, world.taker, 'front_wheel_near');
  putOn(runtime, world.donor, donated, taken.item.uid);
  putOn(runtime, world.taker, taken, donated.item.uid);
  const locker = fitted(runtime, world.looted, 'locker_stowage_mid_near').item;
  const tool = runtime.inventory.itemByUid(world.tool)!;
  const pocket = locker.pockets!.findIndex((entries) => entries.length === 0);
  behindLocker(runtime, world.looted, () =>
    must(runtime.inventory.move(tool, { kind: 'pocket', owner: locker, pocket }).ok ? undefined : 'stow'),
  );
  takeOff(runtime, world.refitted, 'front_wheel_near');
  swing(runtime, world.opened, 'front_door_near', false);
  swing(runtime, world.swinging, 'front_door_near', false);
  advance(runtime, 60 * SWING_SECONDS);
  runtime.session.seat.leave();
  advance(runtime, 30);
};

/** Every item by uid with where it is and its whole value, and each vehicle's full planning copy. */
const observe = (runtime: Runtime) => {
  const { inventory } = runtime;
  // A save settles food to its own instant, so both sessions are read settled.
  const foodAt = foodMillisecondsAt(runtime.sim.calendar);
  const state = inventory.vehicles.snapshotState(foodAt);
  const items = new Map(
    [
      ...savedItemTree(inventory.snapshotState(foodAt), state, 'inventory', {
        rubble: runtime.world.rubble.snapshotState(),
        actors: runtime.actors.snapshotState().actors,
      }),
    ].map(({ item, path }) => [item.uid, { path, item }]),
  );
  const vehicles = new Map(
    state.instances.map(({ id, vehicle }) => [
      id,
      {
        vehicle,
        unsettled: state.unsettled.includes(id),
        // The copy keeps ended swings too, and a save does not.
        swings: state.swings.filter(
          (entry) => entry.id === id && inventory.vehicles.swingingAt(id, entry.fittingId, runtime.sim.time),
        ),
      },
    ]),
  );
  return { items, vehicles };
};

const itemsOfBlock = (observed: ReturnType<typeof observe>, { first, next }: Parked) =>
  Array.from({ length: next - first }, (_, offset) => observed.items.get(first + offset));

const load = async (snapshot: ReturnType<typeof capture>) =>
  (await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup })).snapshot;

const savedOf = (runtime: Runtime, vehicle: Parked) =>
  capture(runtime).world.vehicles.instances.find(({ id }) => id === vehicle.id)!.vehicle;

describe('what a save holds of a vehicle', () => {
  const parked = () => {
    const runtime = build();
    const car = park(runtime, 'hatchback', 1);
    return { runtime, car };
  };

  it('holds no part of a vehicle that is as its factory left it, also after its door was opened and shut', () => {
    const { runtime, car } = parked();
    const use = (open: boolean) => {
      swing(runtime, car, 'front_door_near', open);
      advance(runtime, 60 * SWING_SECONDS);
    };
    expect(savedOf(runtime, car)).not.toHaveProperty('fittings');
    expect(savedOf(runtime, car)).not.toHaveProperty('sites');
    use(true);
    expect(savedOf(runtime, car)).toHaveProperty('fittings');
    use(false);
    expect(savedOf(runtime, car)).not.toHaveProperty('fittings');
  });

  it('refuses at the load a buried item that owns the uid of a part the save left out', async () => {
    const { runtime, car } = parked();
    const snapshot = structuredClone(capture(runtime));
    snapshot.world.rubble.entries.push({
      cell: [0, 0, 0],
      epoch: snapshot.world.rubble.nextEpoch,
      buried: [{ item: { uid: car.first, type: 'rag', count: 1, condition: 1 }, x: 0, y: 0, rotated: false }],
    });
    snapshot.world.rubble.nextEpoch += 1;
    const decoded = await load(snapshot);
    expect(() => createRuntime(decoded)).toThrow('Duplicate item id');
  });

  it('refuses at the load a seat that a vehicle saved short does not have', async () => {
    const { runtime, car } = parked();
    const snapshot = structuredClone(capture(runtime));
    snapshot.character.player.seat = { vehicleId: car.id, fittingId: 'no_such_seat' };
    const decoded = await load(snapshot);
    expect(() => createRuntime(decoded)).toThrow('Missing occupied seat');
  });

  it('loads a save made while a wheel comes off an untouched car, and the job goes on', async () => {
    const { runtime, car } = parked();
    const wrench = runtime.inventory.create('wrench');
    must(runtime.inventory.add(wrench, { kind: 'pile', pos: runtime.session.reach().feet }) ? undefined : 'wrench');
    const wheel = fitted(runtime, car, 'front_wheel_near');
    must(runtime.session.beginVehicleWork('remove', car.id, wheel, wheel.item.uid) ?? undefined);
    advance(runtime, 60);
    expect(savedOf(runtime, car)).not.toHaveProperty('fittings');
    const resumed = createRuntime(await load(capture(runtime)));
    advance(resumed, 60 * 40);
    expect(resumed.inventory.vehicles.get(car.id)!.fittings.map(({ id }) => id)).not.toContain('front_wheel_near');
    expect(savedOf(resumed, car)).toHaveProperty('fittings');
  });
});

describe('a session that saved and loaded against one that never did', () => {
  let world: World;
  const seen: Record<'restored' | 'carried', ReturnType<typeof observe>[]> = { restored: [], carried: [] };
  const fingerprints: string[][] = [];
  const nextUids: number[] = [];
  const seats: Runtime['session']['seat']['occupied'][] = [];

  beforeAll(async () => {
    const unsaved = build();
    world = stage(unsaved);
    const source = build();
    stage(source);
    const decoded = await decodeSave(await encodeFixture(capture(source)), { version: formatVersion, contentLookup });
    const resumed = createRuntime(decoded.snapshot);

    const compare = async (into: keyof typeof seen) => {
      seen[into] = [observe(unsaved), observe(resumed)];
      fingerprints.push([
        await replayStateFingerprint(capture(unsaved)),
        await replayStateFingerprint(capture(resumed)),
      ]);
    };
    await compare('restored');
    seats.push(unsaved.session.seat.occupied, resumed.session.seat.occupied);
    carryOn(unsaved, world);
    carryOn(resumed, world);
    await compare('carried');
    nextUids.push(unsaved.inventory.create('rag').uid, resumed.inventory.create('rag').uid);
  });

  /** What session `which` (0 unsaved, 1 resumed) holds of `parked`, after the restore and after the further steps. */
  const held = (which: 0 | 1, ...parked: Parked[]) =>
    [seen.restored[which]!, seen.carried[which]!].map((observed) =>
      parked.map((vehicle) => [observed.vehicles.get(vehicle.id), itemsOfBlock(observed, vehicle)]),
    );

  it('keeps the uids of an untouched vehicle with kit, a drawn fill, worn and open parts and an absent early site', () => {
    expect(held(1, world.kit)).toEqual(held(0, world.kit));
  });

  it('keeps each wheel two cars swapped, though its uid comes from the other car', () => {
    expect(held(1, world.donor, world.taker)).toEqual(held(0, world.donor, world.taker));
  });

  it('keeps kit taken from a vehicle out of it', () => {
    expect(held(1, world.looted)).toEqual(held(0, world.looted));
  });

  it('keeps the order of the fittings after a wheel is taken off and refitted', () => {
    expect(held(1, world.refitted)).toEqual(held(0, world.refitted));
  });

  it('keeps a door that was open at the save and shut after it', () => {
    expect(held(1, world.opened)).toEqual(held(0, world.opened));
  });

  it('keeps a door still swinging at the save', () => {
    expect(seen.restored[0]!.vehicles.get(world.swinging.id)!.swings).not.toEqual([]);
    expect(held(1, world.swinging)).toEqual(held(0, world.swinging));
  });

  it('keeps the player seated in an untouched car', () => {
    expect(seats[0]).toMatchObject({ vehicleId: world.sat.id });
    expect(seats[1]).toEqual(seats[0]);
    expect(held(1, world.sat)).toEqual(held(0, world.sat));
  });

  it('keeps every item, the next uid and the fingerprint of the save', () => {
    for (const [unsaved, resumed] of [seen.restored, seen.carried]) {
      expect(resumed!.items).toEqual(unsaved!.items);
      expect(resumed!.vehicles).toEqual(unsaved!.vehicles);
    }
    expect(nextUids[1]).toBe(nextUids[0]);
    for (const [unsaved, resumed] of fingerprints) {
      expect(resumed).toBe(unsaved);
    }
  });
});
