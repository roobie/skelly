// A session that saved and loaded cannot be told from one that never did: two sessions run the same steps, one is
// saved, encoded, decoded and restored part way, and both then run on.
import { gunzipSync } from 'node:zlib';
import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { foodMillisecondsAt } from '@skelly/engine/internal/core/food.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import { replayStateFingerprint } from '@skelly/engine/internal/game/inputReplay.ts';
import { Inventory, type Item, type ItemState } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { SessionRestoreError } from '@skelly/engine/session';
import { copyVehicleWorkPlacement, VehicleParts } from '@skelly/engine/vehicles';
import { CHUNK } from '@skelly/engine/world';
import { itemLook } from '@skelly/presentation/internal/render/itemLook.ts';
import { applyItemStateLook } from '@skelly/presentation/internal/render/itemStateLook.ts';
import type { ModelLibrary } from '@skelly/presentation/internal/render/models.ts';
import { WEAR_ATTRIBUTE } from '@skelly/presentation/internal/render/partWear.ts';
import { VehicleMeshes, vehicleDrawing } from '@skelly/presentation/internal/render/vehicles.ts';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { sizedPlacement } from './cargoFitSupport.ts';
import { carriedAbout } from './parkedPoseSupport.ts';
import { parkVehicles } from './parkVehicles.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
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
const CARGO_STATE = /cargo space/i;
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

/** Carries a parked vehicle off its placement, tipped and turned, as its mover leaves it. */
const leave = (runtime: Runtime, { id }: Parked, how: Parameters<typeof carriedAbout>[1]) => {
  const { origin } = runtime.inventory.vehicles.get(id)!;
  const placed = origin.map((value) => value * scale.blockSize) as [number, number, number];
  runtime.inventory.vehicles.carry(id, { pose: carriedAbout(placed, how), moving: false });
};

const must = (refusal: string | undefined) => {
  if (refusal !== undefined) {
    throw new Error(refusal);
  }
};

/** A refusal of either form as `must` reads it. */
const said = (refusal: unknown) => (refusal === undefined ? undefined : JSON.stringify(refusal));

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
  runtime.inventory.cargoReach = () => 'reached';
};

const workedSimSeconds = 30;

/** Starts the job moving `fitting`, a fit of the part just taken off or a removal, works at it, and leaves it paused. */
const leavePaused = (
  runtime: Runtime,
  vehicle: Parked,
  fitting: ReturnType<typeof takeOff>,
  operation: 'fit' | 'remove',
) => {
  const { inventory } = runtime;
  // A fit of a cargo space says the size it marks out, which the floor it goes back on decides.
  const placement =
    operation === 'fit' && fitting.item.cargo
      ? sizedPlacement(inventory, vehicle.id, { support: fitting.supportedBy![0]!, at: fitting.at }, fitting.item.cargo)
      : copyVehicleWorkPlacement(fitting);
  const target = { id: fitting.id, ...placement };
  const { timeGameMinutes } = inventory.vehiclePlacementService(vehicle.id, target, fitting.item.uid)!;
  must(
    said(
      runtime.sim.actions.beginCraft({
        kind: 'partService',
        site: { kind: 'vehicle', vehicleId: vehicle.id, target },
        operation,
        part: fitting.item.type,
        ...(operation === 'fit' && { spare: fitting.item }),
        timeGameMinutes,
      }),
    ),
  );
  advance(runtime, workedSimSeconds);
  runtime.sim.actions.stop();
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
      charge: { battery: 0.25 },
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
  const moved = park(runtime, 'hatchback', 64);
  const slanted = park(runtime, 'cab_over_field_car', 72);
  leave(runtime, moved, { yaw: 0.7, tilt: 0.05, by: [-0.3, 0.2, 5] });
  // A part opened, so this one is stored whole with its kit.
  runtime.inventory.vehicles.setOpen(registry, slanted.id, fitted(runtime, slanted, 'rear_door').id, true);
  leave(runtime, slanted, { yaw: 2.2, tilt: Math.atan(1 / 2), by: [1.3, 1.1, 7] });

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

  const serviced = park(runtime, 'hatchback', 80);
  const laden = park(runtime, 'pickup', 88);
  const cargo = fitted(runtime, laden, 'bed_cargo').item;
  must(
    runtime.inventory.add(runtime.inventory.create('rag'), { kind: 'pocket', owner: cargo, pocket: 0 })
      ? undefined
      : 'load',
  );
  const taken = takeOff(runtime, laden, 'bed_cargo');
  // Both jobs want the hands free and, for the wheel, a wrench and a jack in reach.
  for (const held of Object.values(runtime.inventory.hands)) {
    must(runtime.inventory.move(held!, { kind: 'pile', pos: runtime.session.reach().feet }).ok ? undefined : 'hands');
  }
  for (const needed of ['wrench', 'scissor_jack']) {
    const added = runtime.inventory.add(runtime.inventory.create(needed), {
      kind: 'pile',
      pos: runtime.session.reach().feet,
    });
    must(added ? undefined : needed);
  }
  leavePaused(runtime, serviced, fitted(runtime, serviced, 'front_wheel_near'), 'remove');
  leavePaused(runtime, laden, taken, 'fit');

  swing(runtime, opened, 'front_door_near', true);
  swing(runtime, swinging, 'front_door_near', true);
  advance(runtime, 60 * SWING_SECONDS);
  // Shutting, so its open flag already says what the factory's says and only the swing sets it apart.
  swing(runtime, swinging, 'front_door_near', false);
  runtime.session.seat.sit(sat.id);

  return {
    kit,
    donor,
    taker,
    looted,
    refitted,
    serviced,
    laden,
    opened,
    swinging,
    sat,
    moved,
    slanted,
    tool: tool.uid,
  };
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
  const held = runtime.inventory.vehicles.get(world.laden.id)!.work!;
  must(said(runtime.session.crafting.act(held.uid, 'continue')));
  advance(runtime, 60 * 60);
  swing(runtime, world.opened, 'front_door_near', false);
  swing(runtime, world.swinging, 'front_door_near', true);
  advance(runtime, 60 * SWING_SECONDS);
  runtime.session.seat.leave(ownDoorway(runtime.session));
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
  const parts = VehicleParts.of(registry, inventory.vehicles, scale.blockSize);
  const vehicles = new Map(
    state.instances.map(({ id, vehicle }) => [
      id,
      {
        vehicle,
        stands: inventory.vehicles.stands(id),
        boxes: parts.boxesOf(id),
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
    parkVehicles(runtime.inventory, layout, scale.blockSize);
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

    parkVehicles(resumed.inventory, layout, scale.blockSize);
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

  /** A turn and tip no grid holds, a little way from the placement. */
  const askew = { yaw: 0.7, tilt: 0.4, by: [2, 0.5, 1] } as const;

  it.each([
    ['is not finite', { translation: [0, Number.NaN, 0] }, 'finite'],
    ['stretches', { rotation: [2, 0, 0, 0, 1, 0, 0, 0, 1] }, 'pose'],
    ['shears', { rotation: [1, 0.1, 0, 0, 1, 0, 0, 0, 1] }, 'pose'],
    ['mirrors', { rotation: [-1, 0, 0, 0, 1, 0, 0, 0, 1] }, 'pose'],
  ])('refuses a saved pose that %s', async (_, spoiled, reason) => {
    const { runtime, car } = parked();
    leave(runtime, car, askew);
    const snapshot = structuredClone(capture(runtime));
    Object.assign(snapshot.world.vehicles.instances[0]!.vehicle.pose!, spoiled);
    await expect(encodeFixture(snapshot)).rejects.toThrow(reason);
  });

  it('refuses to save a vehicle that is moving', async () => {
    const { runtime, car } = parked();
    runtime.inventory.vehicles.carry(car.id, { pose: IDENTITY_POSE, moving: true });
    await expect(encodeFixture(capture(runtime))).rejects.toThrow('moving vehicle');
  });

  it('refuses to start a session from a snapshot that holds a moving vehicle', () => {
    const { runtime, car } = parked();
    runtime.inventory.vehicles.carry(car.id, { pose: IDENTITY_POSE, moving: true });
    const snapshot = capture(runtime);
    expect(() => createRuntime(snapshot)).toThrow(SessionRestoreError);
    expect(() => createRuntime(snapshot)).toThrow('moving vehicle');
  });

  it('files a vehicle under the region it stands in, not the one it was placed in', async () => {
    const { runtime, car } = parked();
    const regionOf = async () => {
      const bytes = await encodeFixture(capture(runtime));
      const { regions } = JSON.parse(new TextDecoder().decode(gunzipSync(bytes))).payload.world;
      return Object.keys(regions).filter((key) => regions[key].vehicles.length > 0);
    };
    const placed = await regionOf();
    leave(runtime, car, { by: [2000, 0, 0] });
    const stands = await regionOf();

    expect(stands).not.toEqual(placed);
    expect((await load(capture(runtime))).world.vehicles.instances.map(({ id }) => id)).toEqual([car.id]);
  });

  it('loads a solid car solid and a passable one passable, which turns solid once the body leaves it', async () => {
    const runtime = build();
    const solid = park(runtime, 'hatchback', 8);
    const passable = park(runtime, 'hatchback', 16);
    // One onto the player, who stands at the spawn; the other clear of them, its pose holding a `-0`.
    const onto = [-16 * scale.blockSize, 0, -2 * scale.blockSize] as const;
    leave(runtime, passable, { by: onto });
    runtime.inventory.vehicles.carry(solid.id, {
      pose: { rotation: [1, -0, 0, 0, 1, 0, 0, 0, 1], translation: [0, -0, 4] },
      moving: false,
    });
    advance(runtime, 30);
    const standing = ({ inventory }: Runtime) => [solid, passable].map(({ id }) => inventory.vehicles.stands(id));
    expect(standing(runtime)).toEqual([true, false]);

    const loaded = createRuntime(await load(capture(runtime)));
    const poses = ({ inventory }: Runtime) => [solid, passable].map(({ id }) => inventory.vehicles.carried(id));
    expect(poses(loaded)).toEqual(poses(runtime));
    expect(Object.is(poses(loaded)[0]!.pose.translation[1], -0), 'the -0 as it was carried').toBe(true);
    expect(standing(loaded)).toEqual([true, false]);
    advance(loaded, 30);
    expect(standing(loaded), 'the body still in it').toEqual([true, false]);
    // A seated body is among no others, so taking a seat elsewhere is leaving the car.
    reachAll(loaded);
    expect(loaded.session.seat.sit(solid.id)).toBe('seated');
    advance(loaded, 30);
    expect(standing(loaded)).toEqual([true, true]);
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

  it.each<{ bagged: boolean; kept: Pick<ItemState, 'cargo' | 'pockets'> }>([
    { bagged: false, kept: { cargo: [2, 2, 2], pockets: [[]] } },
    { bagged: true, kept: { cargo: [2, 2, 2], pockets: [[]] } },
    { bagged: false, kept: { pockets: [[]] } },
  ])('refuses at the load a buried empty cargo space that kept $kept, in a bag: $bagged', async ({ bagged, kept }) => {
    const { runtime } = parked();
    const { nextItemUid } = capture(runtime).character.inventory;
    // Empty, yet keeping what only a loaded one has.
    const space: ItemState = { uid: nextItemUid, type: 'cargo_space', count: 1, condition: 1, ...kept };
    const holder = [...registry.items.values()].find(({ container }) => container?.rigid)!;
    const bag: ItemState = {
      uid: nextItemUid + 1,
      type: holder.id,
      count: 1,
      condition: 1,
      pockets: [[{ item: space, x: 0, y: 0, rotated: false }]],
    };
    const snapshot = structuredClone(capture(runtime));
    snapshot.character.inventory.nextItemUid = nextItemUid + 2;
    snapshot.world.rubble.entries.push({
      cell: [0, 0, 0],
      epoch: snapshot.world.rubble.nextEpoch,
      buried: [{ item: bagged ? bag : space, x: 0, y: 0, rotated: false }],
    });
    snapshot.world.rubble.nextEpoch += 1;
    const decoded = await load(snapshot);
    expect(() => createRuntime(decoded)).toThrow(CARGO_STATE);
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

/** A model copy of one box, its surface the model's first material. */
const oneBox = (): Group => {
  const material = new MeshStandardMaterial();
  material.userData = { itemMaterialIndex: 0 };
  return new Group().add(new Mesh(new BoxGeometry(), material));
};

const markBytes = (model: Object3D): number[] =>
  Array.from((model.children[0] as Mesh).geometry.getAttribute(WEAR_ATTRIBUTE).array);

/** The mark bytes each fitting of a build is drawn with, as a renderer started now draws it. */
const drawnMarks = (runtime: Runtime, { id }: Parked) => {
  const copies: Group[] = [];
  const rendered = new VehicleMeshes(
    registry,
    {
      version: 0,
      has: () => true,
      part: () => {
        const copy = oneBox();
        copies.push(copy);
        return copy;
      },
      partLook: () => new Group(),
    } as unknown as ModelLibrary,
    scale.blockSize,
  );
  rendered.sync(runtime.inventory, 0);
  const group = rendered.groupFor(id)!;
  const own = copies.filter((copy) => {
    let node: Object3D | null = copy;
    while (node && node !== group) {
      node = node.parent;
    }
    return node === group;
  });
  const drawn = vehicleDrawing(registry, id, runtime.inventory.vehicles.get(id)!, scale.blockSize);
  const marks = new Map(
    drawn.filter(({ model }) => model !== undefined).map(({ fittingId }, at) => [fittingId, markBytes(own[at]!)]),
  );
  rendered.dispose();
  return marks;
};

/** The mark bytes `item` is drawn with when it is no part of any vehicle. */
const looseMarks = (item: Item) => {
  const copy = oneBox();
  applyItemStateLook(copy, itemLook(registry, item)!, registry);
  return markBytes(copy);
};

const NEAR = 'front_wheel_near';
const FAR = 'front_wheel_far';

/** A field's strength is its third byte. */
const strengthOf = (bytes: readonly number[]) => bytes[2];

describe("a vehicle part's marks through a save", () => {
  it('are the same on a worn car saved short, which drawing it leaves short', async () => {
    const runtime = build();
    const car = park(runtime, 'hatchback', 8, { inputs: { wear: { [NEAR]: 0.6 } } });
    const before = drawnMarks(runtime, car);
    expect(strengthOf(before.get(NEAR)!)).toBeGreaterThan(0);
    expect(savedOf(runtime, car)).not.toHaveProperty('fittings');

    const resumed = createRuntime(await load(capture(runtime)));
    expect(drawnMarks(resumed, car)).toEqual(before);
  });

  it('go with each wheel off its car, loose and onto the other side of another', async () => {
    const runtime = build();
    reachAll(runtime);
    const inputs = { wear: { [NEAR]: 0.6, [FAR]: 0.3 } };
    const one = park(runtime, 'hatchback', 8, { inputs });
    const other = park(runtime, 'hatchback', 16, { inputs });
    const own = [drawnMarks(runtime, one).get(NEAR)!, drawnMarks(runtime, other).get(FAR)!] as const;
    expect(own[0]).not.toEqual(own[1]);

    const near = takeOff(runtime, one, NEAR);
    const far = takeOff(runtime, other, FAR);
    expect([looseMarks(near.item), looseMarks(far.item)]).toEqual(own);

    putOn(runtime, one, near, far.item.uid);
    putOn(runtime, other, far, near.item.uid);
    const swapped = (session: Runtime) => [drawnMarks(session, other).get(FAR)!, drawnMarks(session, one).get(NEAR)!];
    expect(swapped(runtime)).toEqual(own);
    expect(swapped(createRuntime(await load(capture(runtime))))).toEqual(own);
  });
});

describe('a session that saved and loaded against one that never did', () => {
  let world: World;
  const seen: Record<'restored' | 'carried', ReturnType<typeof observe>[]> = { restored: [], carried: [] };
  const fingerprints: string[][] = [];
  const nextUids: number[] = [];
  const seats: Runtime['session']['seat']['occupied'][] = [];
  /** What registering a carried car's placement again, as generating its ground again does, came to. */
  let again: { id: number; added: number };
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
    const before = [...resumed.inventory.vehicles.records].length;
    const { id } = park(resumed, 'cab_over_field_car', 72);
    again = { id, added: [...resumed.inventory.vehicles.records].length - before };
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

  it('keeps a paused removal and a paused fit holding loaded cargo, and finishes the one continued', () => {
    expect(short.saved).not.toContain('serviced');
    expect(short.saved).not.toContain('laden');
    const paused = seen.restored[0]!.vehicles;
    for (const { id } of [world.serviced, world.laden]) {
      expect(paused.get(id)!.vehicle.work?.work?.elapsed).toBeGreaterThan(0);
    }
    const [cargo] = paused.get(world.laden.id)!.vehicle.work!.work!.components;
    expect(cargo!.pockets!.flat()).not.toEqual([]);
    expect(seen.carried[0]!.vehicles.get(world.laden.id)!.vehicle.work).toBeUndefined();
    expect(held(1, world.serviced, world.laden)).toEqual(held(0, world.serviced, world.laden));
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

  it('keeps an untouched car where it was left, at its angle, without storing its parts', () => {
    expect(short.saved).toContain('moved');
    expect(seen.restored[1]!.vehicles.get(world.moved.id)!.vehicle.pose).toBeDefined();
    expect(held(1, world.moved)).toEqual(held(0, world.moved));
  });

  it('keeps a tilted car with its stowed kit and cells, and adds no second one where it was placed', () => {
    expect(short.saved).not.toContain('slanted');
    expect(seen.restored[1]!.vehicles.get(world.slanted.id)!.stands).toBe(true);
    expect(held(1, world.slanted)).toEqual(held(0, world.slanted));
    expect(again).toEqual({ id: world.slanted.id, added: 0 });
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
