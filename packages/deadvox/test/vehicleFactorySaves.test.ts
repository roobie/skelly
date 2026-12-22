// A session that saved and loaded cannot be told from one that never did: two sessions run the same steps, one is
// saved, encoded, decoded and restored part way, and both then run on.
import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { foodMillisecondsAt } from '@skelly/engine/internal/core/food.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { replayStateFingerprint } from '@skelly/engine/internal/game/inputReplay.ts';
import { registerLayoutVehicles } from '@skelly/engine/internal/game/layoutVehicles.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { SessionRestoreError } from '@skelly/engine/session';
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
const STARTER = 'starter_motor';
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
  const tank = 'fuel_tank';
  const kit = park(runtime, 'cab_over_field_car', 0, {
    absent: ['alternator'],
    inputs: {
      wear: { [STARTER]: 0.3 },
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
  swing(runtime, swinging, 'front_door_near', true);
  advance(runtime, 60 * SWING_SECONDS);
  // Shutting, so its open flag already says what the factory's says and only the swing sets it apart.
  swing(runtime, swinging, 'front_door_near', false);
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
  swing(runtime, world.swinging, 'front_door_near', true);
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

  it('holds a car parked with a wheel gone short, and neither a load nor the world made again grows it back', async () => {
    const runtime = build();
    const layout = [
      {
        placementKey: 'proof.stripped',
        blueprint: 'hatchback',
        facing: 'n' as const,
        position: [spawn[0] + 1, spawn[1], spawn[2] + 2].map((value) => value * scale.blockSize) as typeof spawn,
        removed: ['front_wheel_near'],
      },
    ];
    registerLayoutVehicles(runtime.inventory, layout, scale.blockSize);
    const [stripped] = capture(runtime).world.vehicles.instances;
    expect(stripped!.vehicle).not.toHaveProperty('fittings');

    const kept = registry.vehicleBlueprints
      .get('hatchback')!
      .fittings.map((fitting) => fitting.id)
      .filter((fittingId) => fittingId !== 'front_wheel_near');
    const resumed = createRuntime(await load(capture(runtime)));
    const restored = [...resumed.inventory.vehicles.records];
    expect(restored).toHaveLength(1);
    const [restoredId, restoredVehicle] = restored[0]!;
    expect(restoredVehicle.fittings.map((fitting) => fitting.id).sort()).toEqual(kept.sort());

    registerLayoutVehicles(resumed.inventory, layout, scale.blockSize);
    const registered = [...resumed.inventory.vehicles.records];
    expect(registered).toHaveLength(1);
    expect(registered[0]![0]).toBe(restoredId);
    expect(registered[0]![1]).toBe(restoredVehicle);
    expect(savedOf(resumed, { id: restoredId, first: 0, next: 0 })).not.toHaveProperty('fittings');
  });

  /** The one parked car's factory inputs as a save holds them, for a case to spoil. */
  const inputsOf = (snapshot: ReturnType<typeof capture>) => snapshot.world.vehicles.instances[0]!.vehicle.factory!;

  it.each([-0.1, 1, 2])('refuses in the codec factory wear of %s', async (worn) => {
    const { runtime } = parked();
    const snapshot = structuredClone(capture(runtime));
    Object.assign(inputsOf(snapshot), { wear: { [STARTER]: worn } });
    await expect(encodeFixture(snapshot)).rejects.toThrow('wear');
  });

  const noSuch = 'no_such_part';
  it.each([
    ['wear', { wear: { [noSuch]: 0.5 } }],
    ['liquid', { liquids: { [noSuch]: { liquid: 'gasoline', volumeMicrolitres: 1 } } }],
    ['open', { open: [noSuch] }],
  ])('refuses at the load a factory %s key that names no fitting of the blueprint', async (_, spoiled) => {
    const { runtime } = parked();
    const snapshot = structuredClone(capture(runtime));
    Object.assign(inputsOf(snapshot), spoiled);
    const decoded = await load(snapshot);
    expect(() => createRuntime(decoded)).toThrow(SessionRestoreError);
    expect(() => createRuntime(decoded)).toThrow('Invalid vehicle factory build');
  });

  it('refuses a bad whole record as a failed restore', () => {
    const { runtime, car } = parked();
    runtime.inventory.vehicles.setOpen(registry, car.id, 'front_door_near', true);
    const snapshot = structuredClone(capture(runtime));
    const fittings = snapshot.world.vehicles.instances[0]!.vehicle.fittings!;
    fittings[1]!.item.uid = fittings[0]!.item.uid;
    expect(() => createRuntime(snapshot)).toThrow(SessionRestoreError);
  });

  it('draws a stowed fill from the seed in the save, whatever seed the restored entities hold', async () => {
    const runtime = build();
    const kit = park(runtime, 'cab_over_field_car', 1);
    const snapshot = await load(capture(runtime));
    const { seed: saved } = snapshot.character.inventory.entities;
    const restored = Inventory.restoreState(
      registry,
      snapshot.character.inventory,
      new BlockEntities(registry, saved! + 1),
      { vehicles: snapshot.world.vehicles },
    );
    expect(restored.vehicles.get(kit.id)!.fittings).toEqual(runtime.inventory.vehicles.get(kit.id)!.fittings);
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
    expect(() => createRuntime(decoded)).toThrow(SessionRestoreError);
  });
});

describe('a session that saved and loaded against one that never did', () => {
  let world: World;
  const seen: Record<'restored' | 'carried', ReturnType<typeof observe>[]> = { restored: [], carried: [] };
  const fingerprints: string[][] = [];
  const nextUids: number[] = [];
  const seats: Runtime['session']['seat']['occupied'][] = [];
  /** The vehicles the save left short, as their cases' names: at the save, and in a save of the resumed session. */
  const short: Record<'saved' | 'resavedLater', string[]> = { saved: [], resavedLater: [] };
  const shortOf = (runtime: Runtime) =>
    Object.entries(world).flatMap(([name, parked]) =>
      typeof parked === 'object' && !savedOf(runtime, parked).fittings ? [name] : [],
    );

  beforeAll(async () => {
    const unsaved = build();
    world = stage(unsaved);
    const source = build();
    stage(source);
    short.saved = shortOf(source);
    const resumed = createRuntime(await load(capture(source)));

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
    short.resavedLater = shortOf(resumed);
    nextUids.push(unsaved.inventory.create('rag').uid, resumed.inventory.create('rag').uid);
  });

  /** What session `which` (0 unsaved, 1 resumed) holds of `parked`, after the restore and after the further steps. */
  const held = (which: 0 | 1, ...parked: Parked[]) =>
    [seen.restored[which]!, seen.carried[which]!].map((observed) =>
      parked.map((vehicle) => [observed.vehicles.get(vehicle.id), itemsOfBlock(observed, vehicle)]),
    );

  it('keeps the uids of an untouched vehicle with kit, a drawn fill, worn and open parts and an absent early site', () => {
    expect(short.saved).toContain('kit');
    expect(held(1, world.kit)).toEqual(held(0, world.kit));
  });

  it('keeps each wheel two cars swapped, though its uid comes from the other car', () => {
    expect(short.saved).not.toContain('donor');
    expect(short.saved).not.toContain('taker');
    expect(held(1, world.donor, world.taker)).toEqual(held(0, world.donor, world.taker));
  });

  it('keeps kit taken from a vehicle out of it', () => {
    expect(short.saved).not.toContain('looted');
    expect(held(1, world.looted)).toEqual(held(0, world.looted));
  });

  it('keeps the order of the fittings after a wheel is taken off and refitted', () => {
    expect(short.saved).not.toContain('refitted');
    expect(held(1, world.refitted)).toEqual(held(0, world.refitted));
  });

  it('keeps a door that was open at the save and shut after it', () => {
    expect(short.saved).not.toContain('opened');
    expect(short.resavedLater).toContain('opened');
    expect(held(1, world.opened)).toEqual(held(0, world.opened));
  });

  it('keeps a door still swinging shut at the save', () => {
    expect(short.saved).not.toContain('swinging');
    expect(seen.restored[0]!.vehicles.get(world.swinging.id)!.swings).not.toEqual([]);
    expect(held(1, world.swinging)).toEqual(held(0, world.swinging));
  });

  it('keeps the player seated in an untouched car', () => {
    expect(short.saved).toContain('sat');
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
