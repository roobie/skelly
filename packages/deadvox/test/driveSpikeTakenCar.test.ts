// What the drive spike does with a car it has taken: a build that changes under it, a driver who moves over, and the
// collision wireframe.
import { readFileSync } from 'node:fs';
import type { Registry } from '@skelly/engine/content';
import { DRIVE_KEYS } from '@skelly/engine/input';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import type { MotionStep, VehicleMotionPort } from '@skelly/engine/internal/core/vehicleMotionPort.ts';
import { applyPose, IDENTITY_POSE, type RigidPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { carModelOf, copyVehicleWorkPlacement, driverSeatOf, IDLE_INPUT, underRemoval } from '@skelly/engine/vehicles';
import { CHUNK } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import type { VehicleCarry } from '@skelly/presentation/internal/render/vehicles.ts';
import { LineSegments, type Matrix4, Quaternion, Scene, Vector3 } from 'three';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { createDriveSpike } from '../src/debug/driveSpike/index.ts';
import { storedLap } from '../src/debug/driveSpike/lap.ts';
import { SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { CONTACT_MODELS } from '../src/vehicleMotion/contactModels.ts';
import { fixtureHatch } from './fixtureCar.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { advance, blockId, createRuntime, fixtureActorColumn, registry, scale } from './snapshotTestSupport.ts';
import { api, FLAT, GRAVITY, sourceOf } from './vehicleTestSupport.ts';

/** Simulated frames enough for a car put down a metre up to come to rest. */
const REST_FRAMES = 240;
/** Reaches past where the longest drive here ends. */
const FLOOR_BLOCKS = 96;
/** Far below what an eye can see and far above rounding, and below the centimetre or so a free car bobs on its springs. */
const UNMOVED = 1e-3;

const spawn: [number, number, number] = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];
/** The car's side stands clear of the player, so a part taken off has ground to land on. */
const ORIGIN: [number, number, number] = [spawn[0], Math.floor(spawn[1]), spawn[2] + 7];

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** A vehicle physics port for the game's own motion, whose car stands wherever it was started. */
const standingPort = (): VehicleMotionPort => {
  let pose: MotionStep['pose'];
  let wheels = 0;
  return {
    contactModel: 'standing',
    activate: (build, at) => {
      pose = at;
      wheels = build.car.wheels.length;
    },
    step: () => ({ pose, velocity: { x: 0, y: 0, z: 0 }, heldUp: true, wheels: [] }),
    wheelSpeeds: () => new Array<number>(wheels).fill(0),
    snapshot: () => ({}),
    restore: () => undefined,
    groundNeeded: () => [],
    release: () => undefined,
  };
};

/** A session on a floor with one car, short of the wheels `absent` names, and a drive spike on it as a page makes one. */
const driven = (absent: readonly string[] = [], content: Registry = registry) => {
  /** The driving keys a player holds at a wheel the game drives. */
  const gameKeys = { throttle: false, brake: false, left: false, right: false, starter: false };
  const runtime = createRuntime(undefined, false, undefined, {
    spawn,
    registry: content,
    vehicleMotion: { port: standingPort(), columnPublished: () => true },
    // The cells a car leaves are judged for what rested on them.
    terrainDestruction: (world) => ({
      terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })),
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    }),
    sampleAtPlayerTick: (_tick, live) => ({ ...live, drive: gameKeys }),
  });
  for (let dx = -FLOOR_BLOCKS; dx <= FLOOR_BLOCKS; dx++) {
    for (let dz = -FLOOR_BLOCKS; dz <= FLOOR_BLOCKS; dz++) {
      const [x, y, z] = ORIGIN.map(Math.floor) as [number, number, number];
      runtime.world.setBlock(x + dx, y - 1, z + dz, blockId('planks'));
    }
  }
  const id = runtime.inventory.registerVehicle(
    { placementKey: 'taken.car', blueprint: 'hatchback', origin: ORIGIN, facing: 'e' },
    absent,
  );
  const held = new Set<string>();
  const notices: string[] = [];
  let drawn: VehicleCarry | undefined;
  const scene = new Scene();
  const hooks = {
    engine: { scene, config: { scale, radiusChunks: 2 }, registry: content, world: runtime.world },
    keyboard: { held: (code: string) => held.has(code), registry: { label: (action: string) => action } },
    sim: runtime.sim,
    seat: runtime.session.seat,
    inventory: runtime.inventory,
    drive: runtime.session.drive,
    body: runtime.session.body,
    vehicleMeshes: {
      carry: (_id: number, carry: VehicleCarry | undefined) => {
        drawn = carry;
      },
    },
    vehicleAudio: { feed: () => undefined },
    showNotice: (text: string) => void notices.push(text),
  } as unknown as DebugHooks;
  /** The files the spike offers the player to save. */
  const offered: string[] = [];
  const spike = createDriveSpike(hooks, {
    offer: (name) => void offered.push(name),
    choose: async () => undefined,
  });
  /** Frames as the page runs them: the simulation steps, then the spike follows its clock. */
  const run = (frames: number): void => {
    for (let frame = 0; frame < frames; frame++) {
      advance(runtime, 1);
      spike.advance();
    }
  };
  /** The debug take, which seats the player at the wheel, with the car it sets down left to come to rest. */
  const take = async (): Promise<void> => {
    await spike.takeNearestCar();
    run(REST_FRAMES);
  };
  /** Gets out by the door, opening it first and waiting for it to swing where it is shut; what leaving came to. */
  const getOut = () => {
    const doorway = ownDoorway(runtime.session);
    if (runtime.session.seat.leave(doorway) === 'doorShut') {
      runtime.session.seat.door(doorway);
      run(REST_FRAMES);
      runtime.session.seat.leave(doorway);
    }
    run(2);
    return runtime.session.seat.occupied === undefined;
  };
  /** Gets back into the car the spike has taken. */
  const getIn = (): void => {
    runtime.session.seat.sit(id);
    run(2);
  };
  return { runtime, id, spike, run, held, gameKeys, scene, offered, notices, take, getIn, getOut, drawn: () => drawn };
};

/** Starts the engine, puts the car in first and holds the throttle for `frames`, as a driver does. */
const driveOff = ({ spike, run, held }: ReturnType<typeof driven>, frames: number): void => {
  held.add(DRIVE_KEYS.starter);
  run(60);
  held.delete(DRIVE_KEYS.starter);
  spike.handleAction('drive.gear.1');
  held.add(DRIVE_KEYS.throttle);
  run(frames);
};

/** Brakes the car to a stand and leaves it there. */
const stop = ({ run, held }: ReturnType<typeof driven>): void => {
  held.delete(DRIVE_KEYS.throttle);
  held.add(DRIVE_KEYS.brake);
  run(REST_FRAMES * 2);
  held.delete(DRIVE_KEYS.brake);
  run(REST_FRAMES);
};

/**
 * How far, in metres, the car as drawn has any of three points of its build, on its hull or on a part drawn apart from
 * it such as a wheel, from where `pose` puts them.
 */
const strayOf = ({ body, parts }: VehicleCarry, pose: RigidPose): number => {
  const [x, y, z] = ORIGIN.map((value) => value * scale.blockSize) as [number, number, number];
  const moves = [body, ...Array.from(parts.values(), (part) => body.clone().multiply(part))];
  return Math.max(
    ...(
      [
        [x, y, z],
        [x + 2, y, z],
        [x, y, z + 2],
      ] as const
    ).flatMap((point) =>
      moves.map((move) => new Vector3(...point).applyMatrix4(move).distanceTo(new Vector3(...applyPose(pose, point)))),
    ),
  );
};

/** How far, in metres, the hull as drawn has the corner of its build from where `before` drew it. */
const movedSince = (before: Matrix4, { body }: VehicleCarry): number => {
  const corner = new Vector3(...ORIGIN).multiplyScalar(scale.blockSize);
  return corner.clone().applyMatrix4(body).distanceTo(corner.clone().applyMatrix4(before));
};

/** The car as drawn without its parts, for a drive on which its wheels have turned. */
const hullOf = ({ body }: VehicleCarry): VehicleCarry => ({ body, parts: new Map() });

/** Takes the part in `fittingId` off build `id`, or fits back the one so taken, as finished work on it does. */
const takeOff = ({ runtime, id }: ReturnType<typeof driven>, fittingId: string) => {
  const fitting = runtime.inventory.vehicles.get(id)!.fittings.find((candidate) => candidate.id === fittingId)!;
  const target = { vehicleId: id, fittingId, itemUid: fitting.item.uid, placement: fitting };
  const [x, y, z] = ORIGIN.map(Math.floor) as [number, number, number];
  const removed = runtime.inventory.vehicleTransfer({
    ...target,
    kind: 'remove',
    output: { kind: 'pile', pos: [x - 6, y, z] },
  });
  return {
    removed,
    fitBack: () => runtime.inventory.vehicleTransfer({ ...target, kind: 'install' }),
  };
};

/** The fitting a driver of the car `driven` registers sits in. */
const driverSeatIn = ({ runtime, id }: ReturnType<typeof driven>): string =>
  driverSeatOf(runtime.inventory.registry, runtime.inventory.vehicles.get(id)!)!.fittingId;

/** The shipped content, changed as a pack may author it so that work can take out the driver's seat. */
const serviceableSeat = (): Registry => {
  const items = new Map(registry.items);
  const blueprint = registry.vehicleBlueprints.get('hatchback')!;
  const driverSeat = driverSeatIn(driven());
  const seat = blueprint.fittings.find(({ id }) => id === driverSeat)!;
  const provider = blueprint.fittings.find(({ id }) => id === seat.supportedBy[0])!.part;
  const [seatDef, providerDef] = [items.get(seat.part)!, items.get(provider)!];
  const mount = seatDef.vehicle!.mount ?? 'fixture_mount';
  items.set(seat.part, { ...seatDef, vehicle: { ...seatDef.vehicle!, mount } });
  items.set(provider, {
    ...providerDef,
    vehicle: { ...providerDef.vehicle!, sites: { ...providerDef.vehicle!.sites, [seat.id]: 'Fixture site' } },
  });
  const worked = {
    ...seat,
    service: { mount, timeGameMinutes: gameMinutes(1), qualities: {} },
    site: seat.site ?? { provider, key: seat.id },
  };
  const fittings = blueprint.fittings.map((fitting) => (fitting === seat ? worked : fitting));
  const vehicleBlueprints = new Map(registry.vehicleBlueprints).set(blueprint.id, { ...blueprint, fittings });
  return { ...registry, items, vehicleBlueprints };
};

/**
 * Starts the work that takes the part in `fittingId` out of the build, with the player's hands emptied for it, as a
 * player does from beside the build.
 */
const startRemoval = ({ runtime, id }: ReturnType<typeof driven>, fittingId: string): void => {
  const { inventory, sim } = runtime;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
      throw new Error('The hand did not empty');
    }
  }
  const { fittings, sites } = inventory.vehicles.get(id)!;
  const part = fittings.find((fitting) => fitting.id === fittingId)!.item.type;
  const site = sites.find((candidate) => candidate.id === fittingId)!;
  const service = (site.service ?? inventory.registry.items.get(part)!.vehicle!.service)!;
  for (const [quality, level] of Object.entries(service.qualities)) {
    const tool = [...inventory.registry.items.values()].find((def) => (def.tool?.qualities[quality] ?? 0) >= level)!.id;
    if (!inventory.add(inventory.create(tool), { kind: 'pile', pos: inventory.dropFeet()! })) {
      throw new Error(`The ${tool} did not fit`);
    }
  }
  const refusal = sim.actions.beginCraft({
    kind: 'partService',
    site: { kind: 'vehicle', vehicleId: id, target: { id: fittingId, ...copyVehicleWorkPlacement(site) } },
    operation: 'remove',
    part,
    timeGameMinutes: service.timeGameMinutes,
  });
  if (refusal !== undefined) {
    throw new Error(`The removal did not start: ${JSON.stringify(refusal)}`);
  }
};

/** Works the started removal through to its end. */
const finishRemoval = ({ runtime, id }: ReturnType<typeof driven>): void => {
  const { duration, elapsed } = runtime.inventory.vehicles.get(id)!.work!.work!;
  runtime.sim.scheduler.advance((duration - elapsed) / runtime.sim.clock.ratio + 1);
  if (runtime.inventory.vehicles.get(id)!.work) {
    throw new Error(`The removal did not finish: ${JSON.stringify(runtime.sim.actions.job)}`);
  }
};

const wheelAt = (side: 'front' | 'rear'): [string, string] => {
  const { runtime, id } = driven();
  const { wheels } = carModelOf(registry, runtime.inventory.vehicles.get(id)!);
  const [one, other] = wheels.filter(({ axle }) => axle[2] > 0 === (side === 'front'));
  return [one!.fittingId!, other!.fittingId!];
};

/** How far the drawn car leans from level, in radians. */
const leanOf = ({ body }: VehicleCarry): number =>
  new Vector3(0, 1, 0).transformDirection(body).angleTo(new Vector3(0, 1, 0));

/** How far the part `fittingId` turns over `frames`, in radians. */
const turnOf = ({ run, drawn }: ReturnType<typeof driven>, fittingIds: readonly string[], frames: number) => {
  const read = () => fittingIds.map((id) => new Quaternion().setFromRotationMatrix(drawn()!.parts.get(id)!));
  const from = read();
  run(frames);
  return read().map((to, at) => to.angleTo(from[at]!));
};

describe('a car the drive holds, whose parts have changed', () => {
  it('is read again turning as it was, when it is moving', () => {
    const car = fixtureHatch(1200);
    const spike = new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
    spike.addCar(car.model, car.placement, 0, CONTACT_MODELS.raycast);
    spike.driveInput = { ...IDLE_INPUT, throttle: 1, steer: 1 };
    for (let step = 0; step < 120; step++) {
      spike.step();
    }
    const { angularSpeed, angularVelocity } = spike.carPose()!;
    expect(angularSpeed).toBeGreaterThan(0.1);

    spike.refit(car.model, false, CONTACT_MODELS.raycast);

    expect(spike.carPose()!.angularVelocity).toEqual(angularVelocity);
    spike.dispose();
  });

  it('rolls on and stands on a wheel fitted since the driver sat in it, without moving for it', async () => {
    const [wheel, other] = wheelAt('front');
    const fixture = driven();
    const { runtime, run, drawn, take, getIn, getOut, id } = fixture;
    const work = takeOff(fixture, wheel);
    expect(work.removed).toBeUndefined();
    await take();
    expect(getOut()).toBe(true);
    const stood = runtime.inventory.vehicles.carried(id)!;
    expect(stood.moving).toBe(false);
    const stoodAs = drawn()!.body.clone();
    expect(work.fitBack()).toBeUndefined();
    run(2);
    // Read again where it stands, it stands at once: a build counted as moving blocks nothing and takes no one in.
    expect(runtime.inventory.vehicles.carried(id)).toEqual(stood);
    getIn();
    run(REST_FRAMES);
    expect(movedSince(stoodAs, drawn()!)).toBeLessThan(UNMOVED);

    // Far enough for the wheels to turn and the car to sag, and short of the edge of the floor.
    driveOff(fixture, REST_FRAMES);

    expect(drawn()!.parts.has(wheel)).toBe(true);
    const [fitted, stayed] = turnOf(fixture, [wheel, other], 12);
    expect(stayed).toBeGreaterThan(0.1);
    expect(fitted).toBeCloseTo(stayed!, 1);
    // Short of the wheel the car sags onto that corner by several times this.
    expect(leanOf(drawn()!)).toBeLessThan(0.05);
  });

  it('drives on without a wheel the driver got out to take off, its engine still running', async () => {
    const [wheel] = wheelAt('rear');
    const fixture = driven();
    const { run, held, drawn, take, getIn, getOut, id, runtime } = fixture;
    await take();
    driveOff(fixture, 60);
    stop(fixture);
    const stopped = strayOf(hullOf(drawn()!), IDENTITY_POSE);

    expect(getOut()).toBe(true);
    startRemoval(fixture, wheel);
    finishRemoval(fixture);
    getIn();
    run(2);
    expect(drawn()!.parts.has(wheel)).toBe(false);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE)).toBeCloseTo(stopped, 1);

    // No starter: the engine that was running still is.
    held.add(DRIVE_KEYS.throttle);
    // Far enough to show it drives, and short of the edge of the floor.
    run(90);
    expect(runtime.inventory.vehicles.carried(id)?.moving).toBe(true);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE) - stopped).toBeGreaterThan(1);
  });
});

describe('a car the player sits in but does not drive', () => {
  /** Moves the seated player between the wheel and the passenger's seat, whichever they are not in. */
  const changeSeat = ({ runtime, id }: ReturnType<typeof driven>): string => {
    const from = runtime.session.seat.occupied!.fittingId;
    const to = runtime.inventory.vehicles
      .get(id)!
      .fittings.find(
        (fitting) =>
          fitting.id !== from &&
          registry.items.get(fitting.item.type)!.vehicle!.capabilities.includes('seat') &&
          runtime.inventory.canReachVehicle(id, fitting.id),
      )!.id;
    const refused = runtime.session.seat.move(id, from, to);
    if (refused !== undefined) {
      throw new Error(`The move was refused: ${refused}`);
    }
    return to;
  };

  it('drops the lap being recorded when the driver moves over', async () => {
    /** How many laps there are to save once the record key is pressed again, after `overAndBack` moves or not. */
    const laps = async (overAndBack: boolean): Promise<number> => {
      const fixture = driven();
      const { spike, run, take, offered } = fixture;
      await take();
      spike.toggleRecording();
      // The lap starts with the car set down a little above the ground, and nobody moves over until it rests.
      run(REST_FRAMES * 2);
      if (overAndBack) {
        changeSeat(fixture);
        run(2);
        changeSeat(fixture);
        run(2);
      }
      // Ends a recording still running, which keeps it as a lap; with none running it starts one.
      spike.toggleRecording();
      spike.saveLap();
      return offered.length;
    };

    expect(await laps(false), 'still at the wheel').toBe(1);
    expect(await laps(true), 'over and back').toBe(0);
  });

  it('stands parked with its engine left running while the driver sits beside the wheel', async () => {
    const fixture = driven();
    const { runtime, id, spike, run, held, drawn, take } = fixture;
    await take();
    driveOff(fixture, 60);
    stop(fixture);
    const passenger = changeSeat(fixture);
    run(2);
    expect(runtime.session.seat.occupied?.fittingId).toBe(passenger);
    expect([spike.carContext, spike.driving]).toEqual(['seated', false]);
    const stood = strayOf(hullOf(drawn()!), IDENTITY_POSE);

    held.add(DRIVE_KEYS.throttle);
    run(90);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE)).toBeCloseTo(stood, 1);

    held.delete(DRIVE_KEYS.throttle);
    changeSeat(fixture);
    run(2);
    // No starter: the engine that was running still is.
    held.add(DRIVE_KEYS.throttle);
    run(90);
    expect(runtime.inventory.vehicles.carried(id)?.moving).toBe(true);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE) - stood).toBeGreaterThan(1);
  });
});

describe('the bench asked for a car it must not take', () => {
  it('takes no car by any command while the game itself moves one', async () => {
    const fixture = driven();
    const { runtime, id, spike, run, gameKeys, offered, notices, take, getOut } = fixture;
    await take();
    expect(runtime.session.seat.occupied?.vehicleId).toBe(id);
    expect(spike.driving).toBe(true);
    // A lap to replay.
    spike.toggleRecording();
    run(10);
    spike.toggleRecording();
    spike.saveLap();
    expect(offered).toHaveLength(1);
    stop(fixture);
    expect(getOut()).toBe(true);
    const other = runtime.inventory.registerVehicle({
      placementKey: 'taken.other',
      blueprint: 'hatchback',
      origin: [ORIGIN[0], ORIGIN[1], ORIGIN[2] + 8],
      facing: 'e',
    });
    runtime.session.seat.sit(other);
    run(2);
    gameKeys.throttle = true;
    run(10);
    expect(runtime.session.drive.moving()).toBe(true);
    const left = runtime.inventory.vehicles.carried(id);

    const refused = async (command: string, give: () => unknown) => {
      const heard = notices.length;
      await give();
      expect(notices.length, command).toBeGreaterThan(heard);
      run(2);
      expect(runtime.session.seat.occupied?.vehicleId, command).toBe(other);
      expect(spike.driving, command).toBe(false);
      expect(runtime.inventory.vehicles.carried(id), command).toEqual(left);
    };
    await refused('take', () => spike.takeNearestCar());
    await refused('record', () => spike.toggleRecording());
    await refused('replay', () => spike.replay());
  });

  it('keeps no stored lap when a replay of it is refused', async () => {
    onTestFinished(() => void vi.unstubAllGlobals());
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
    const first = driven();
    await first.take();
    first.spike.toggleRecording();
    first.run(10);
    first.spike.toggleRecording();
    first.spike.saveLap();
    const fixture = driven([], serviceableSeat());
    const { runtime, id, spike, offered, notices } = fixture;
    expect(storedLap()?.car).toBe(runtime.inventory.vehicles.get(id)!.placementKey);
    startRemoval(fixture, driverSeatIn(fixture));
    const before = spike.lapState;
    const heard = notices.length;

    await spike.replay();

    expect(notices.length).toBeGreaterThan(heard);
    expect(runtime.session.seat.occupied).toBeUndefined();
    expect(spike.lapState).toBe(before);
    spike.saveLap();
    expect(offered).toEqual([]);
  });

  it('takes no car whose driver’s seat is being taken out', async () => {
    const fixture = driven([], serviceableSeat());
    const { runtime, id, spike, notices, take } = fixture;
    const seat = driverSeatIn(fixture);
    startRemoval(fixture, seat);
    expect(underRemoval(runtime.inventory.vehicles.get(id), seat)).toBe(true);
    const heard = notices.length;

    await take();

    expect(notices.length).toBeGreaterThan(heard);
    expect(runtime.session.seat.occupied).toBeUndefined();
    expect(spike.car).toBeUndefined();
  });
});

it('draws no collision wireframe until it is asked for, then draws it at once', async () => {
  const { spike, run, scene, take } = driven();
  const shownLines = (): number[] =>
    scene.children.flatMap((child) =>
      child instanceof LineSegments && child.visible ? [child.geometry.drawRange.count] : [],
    );
  await take();

  expect(spike.wireframe).toBe(false);
  expect(shownLines()).toEqual([]);
  spike.toggleWireframe();
  run(1);

  expect(shownLines().length).toBeGreaterThan(0);
  expect(shownLines().every((count) => count > 0 && Number.isFinite(count))).toBe(true);
});
