// A driver who gets into a car, on foot or by a load, takes the drive up on the car exactly where and how it stands.
import { readFileSync } from 'node:fs';
import { DRIVE_KEYS } from '@skelly/engine/input';
import { applyPose, carriedPose, IDENTITY_POSE, type RigidPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { carModelOf, IDLE_INPUT } from '@skelly/engine/vehicles';
import { CHUNK } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import type { VehicleCarry } from '@skelly/presentation/internal/render/vehicles.ts';
import { LineSegments, Quaternion, Scene, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { bodyCarriedBy } from '../src/debug/driveSpike/carRest.ts';
import { createDriveSpike } from '../src/debug/driveSpike/index.ts';
import { SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { CONTACT_MODELS } from '../src/vehicleMotion/contactModels.ts';
import { fixtureHatch } from './driveSpikeFixtureCar.ts';
import { api, FLAT, GRAVITY, sourceOf } from './driveSpikeSupport.ts';
import { carriedAbout } from './parkedPoseSupport.ts';
import { advance, blockId, createRuntime, fixtureActorColumn, registry, scale } from './snapshotTestSupport.ts';

/** Simulated frames enough for a car put down a metre up to come to rest. */
const REST_FRAMES = 240;
const FLOOR_BLOCKS = 40;
/** Far below what an eye can see and far above rounding, and below the centimetre or so a free car bobs on its springs. */
const UNMOVED = 1e-3;

const spawn: [number, number, number] = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];
const ORIGIN: [number, number, number] = [spawn[0], Math.floor(spawn[1]), spawn[2] + 2];

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** A session on a floor with one car, short of the wheels `absent` names, and a drive spike on it as a page makes one. */
const driven = (absent: readonly string[] = []) => {
  const runtime = createRuntime(undefined, false, undefined, { spawn });
  for (let dx = -FLOOR_BLOCKS; dx <= FLOOR_BLOCKS; dx++) {
    for (let dz = -FLOOR_BLOCKS; dz <= FLOOR_BLOCKS; dz++) {
      const [x, y, z] = ORIGIN.map(Math.floor) as [number, number, number];
      runtime.world.setBlock(x + dx, y - 1, z + dz, blockId('planks'));
    }
  }
  const parkHatchback = (placementKey: string, origin: [number, number, number], without: readonly string[] = []) =>
    runtime.inventory.registerVehicle({ placementKey, blueprint: 'hatchback', origin, facing: 'e' }, without);
  const id = parkHatchback('resume.car', ORIGIN, absent);
  const held = new Set<string>();
  let drawn: VehicleCarry | undefined;
  const scene = new Scene();
  const hooks = {
    engine: { scene, config: { scale, radiusChunks: 2 }, registry, world: runtime.world },
    keyboard: { held: (code: string) => held.has(code), registry: { label: (action: string) => action } },
    sim: runtime.sim,
    seat: runtime.session.seat,
    drivingOpen: () => false,
    inventory: runtime.inventory,
    body: runtime.session.body,
    vehicleMeshes: {
      carry: (_id: number, carry: VehicleCarry | undefined) => {
        drawn = carry;
      },
    },
    vehicleAudio: { feed: () => undefined },
    showNotice: () => undefined,
  } as unknown as DebugHooks;
  /** The files the spike offers the player to save. */
  const offered: string[] = [];
  const spike = createDriveSpike(hooks, {
    offer: (name) => void offered.push(name),
    choose: async () => undefined,
  });
  /** Frames as the page runs them: the simulation steps, then the spike follows its clock. */
  const frame = (): void => {
    advance(runtime, 1);
    spike.advance();
  };
  const run = async (frames: number): Promise<void> => {
    frame();
    // A seat is taken up again only once Rapier's promise has resolved, which is before the next task.
    await new Promise((resolve) => setImmediate(resolve));
    for (let after = 1; after < frames; after++) {
      frame();
    }
  };
  /** Gets out by the door, opening it first and waiting for it to swing where it is shut; what leaving came to. */
  const getOut = async () => {
    if (runtime.session.seat.leave() === 'doorShut') {
      runtime.session.seat.door();
      await run(REST_FRAMES);
      runtime.session.seat.leave();
    }
    await run(2);
    return runtime.session.seat.occupied === undefined;
  };
  const getIn = async (vehicleId: number): Promise<void> => {
    runtime.session.seat.sit(vehicleId);
    await run(2);
  };
  return { runtime, id, spike, run, held, scene, offered, parkHatchback, getIn, getOut, drawn: () => drawn };
};

it('puts the body of a tipped car where the build it carries is left', () => {
  const parked = { position: [3, 1, -2], yaw: 0.9 } as const;
  const left = carriedAbout(parked.position, { yaw: 0.7, tilt: 1.2, by: [1, 0.5, -4] });
  const read = carriedPose(parked, bodyCarriedBy(parked, left));
  for (const part of ['rotation', 'translation'] as const) {
    for (const [at, value] of left[part].entries()) {
      expect(read[part][at], `${part} ${at}`).toBeCloseTo(value, 9);
    }
  }
});

/** Starts the engine, puts the car in first and holds the throttle for `frames`, as a driver does. */
const driveOff = async ({ spike, run, held }: ReturnType<typeof driven>, frames: number): Promise<void> => {
  held.add(DRIVE_KEYS.starter);
  await run(60);
  held.delete(DRIVE_KEYS.starter);
  spike.handleAction('drive.gear.1');
  held.add(DRIVE_KEYS.throttle);
  await run(frames);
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

/** The car as drawn without its parts, for a drive on which its wheels have turned. */
const hullOf = ({ body }: VehicleCarry): VehicleCarry => ({ body, parts: new Map() });

const frontWheel = (): string => {
  const { runtime, id } = driven();
  const { wheels } = carModelOf(registry, runtime.inventory.vehicles.get(id)!);
  return wheels.find(({ axle }) => axle[2] > 0)!.fittingId!;
};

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
const turnOf = async ({ run, drawn }: ReturnType<typeof driven>, fittingIds: readonly string[], frames: number) => {
  const read = () => fittingIds.map((id) => new Quaternion().setFromRotationMatrix(drawn()!.parts.get(id)!));
  const from = read();
  await run(frames);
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
    const { run, drawn, getIn, getOut, id } = fixture;
    const work = takeOff(fixture, wheel);
    expect(work.removed).toBeUndefined();
    await getIn(id);
    expect(await getOut()).toBe(true);
    expect(work.fitBack()).toBeUndefined();
    await run(2);
    // Read again where it stands, it stands at once: a build counted as moving blocks nothing and takes no one in.
    expect(fixture.runtime.inventory.vehicles.carried(id)).toEqual({ pose: IDENTITY_POSE, moving: false });
    await getIn(id);
    await run(REST_FRAMES);
    expect(strayOf(drawn()!, IDENTITY_POSE)).toBeLessThan(UNMOVED);

    await driveOff(fixture, REST_FRAMES);

    expect(drawn()!.parts.has(wheel)).toBe(true);
    const [fitted, stayed] = await turnOf(fixture, [wheel, other], 12);
    expect(stayed).toBeGreaterThan(0.1);
    expect(fitted).toBeCloseTo(stayed!, 1);
    // Short of the wheel the car sags onto that corner by several times this.
    expect(leanOf(drawn()!)).toBeLessThan(0.05);
  });

  it('drives on without a wheel taken off while the driver sits, its engine still running', async () => {
    const [wheel] = wheelAt('rear');
    const fixture = driven();
    const { run, held, drawn, getIn, id, runtime } = fixture;
    await getIn(id);
    await driveOff(fixture, 60);
    held.delete(DRIVE_KEYS.throttle);
    held.add(DRIVE_KEYS.brake);
    await run(REST_FRAMES * 2);
    held.delete(DRIVE_KEYS.brake);
    await run(REST_FRAMES);
    const stopped = strayOf(hullOf(drawn()!), IDENTITY_POSE);

    const work = takeOff(fixture, wheel);
    expect(work.removed).toBeUndefined();
    await run(2);
    expect(drawn()!.parts.has(wheel)).toBe(false);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE)).toBeCloseTo(stopped, 1);

    // No starter: the engine that was running still is.
    held.add(DRIVE_KEYS.throttle);
    // Far enough to show it drives, and short of the edge of the floor.
    await run(90);
    expect(runtime.inventory.vehicles.carried(id)?.moving).toBe(true);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE) - stopped).toBeGreaterThan(1);
  });
});

describe('a drive taken up in a car the driver gets into', () => {
  const placed = ORIGIN.map((value) => value * scale.blockSize) as [number, number, number];
  it.each([
    { car: 'parked where it is placed', short: false, left: undefined },
    // Drawn level on three wheels, which its springs alone would not hold.
    { car: 'short a front wheel', short: true, left: undefined },
    // Tipped in the air, which nothing but a hold keeps there.
    { car: 'left tipped', short: false, left: carriedAbout(placed, { tilt: 0.4, by: [0, 0.5, 0] }) },
  ])('does not move a car $car, getting in or getting in again', async ({ short, left }) => {
    const { runtime, id, spike, run, drawn, getIn, getOut } = driven(short ? [frontWheel()] : []);
    const stands = left ?? IDENTITY_POSE;
    if (left) {
      runtime.inventory.vehicles.carry(id, { pose: left, moving: false });
    }
    for (const turn of ['first', 'second']) {
      // biome-ignore lint/performance/noAwaitInLoops: the second turn gets in after the first has got out.
      await getIn(id);
      expect(spike.driving, turn).toBe(true);
      let most = 0;
      for (let frame = 0; frame < REST_FRAMES; frame++) {
        // biome-ignore lint/performance/noAwaitInLoops: frames run one after another, and each is looked at.
        await run(1);
        most = Math.max(most, strayOf(drawn()!, stands));
      }
      expect(most, turn).toBeLessThan(UNMOVED);
      expect(runtime.inventory.vehicles.carried(id), turn).toEqual({ pose: stands, moving: false });
      expect(await getOut(), turn).toBe(true);
    }
  });

  it('lets the car move once the driver asks it to start', async () => {
    const fixture = driven();
    const { runtime, id, drawn, getIn } = fixture;
    await getIn(id);

    expect(runtime.inventory.vehicles.carried(id)?.moving, 'held until asked').toBe(false);
    await driveOff(fixture, REST_FRAMES);

    expect(runtime.inventory.vehicles.carried(id)?.moving).toBe(true);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE)).toBeGreaterThan(1);
  });

  it('leaves a driven car where it stopped when the driver gets into another', async () => {
    const fixture = driven();
    const { runtime, id, run, held, parkHatchback, getIn, getOut } = fixture;
    const other = parkHatchback('resume.other', [ORIGIN[0], ORIGIN[1], ORIGIN[2] + 12]);
    await getIn(id);
    await driveOff(fixture, 90);
    held.delete(DRIVE_KEYS.throttle);
    held.add(DRIVE_KEYS.brake);
    await run(REST_FRAMES * 2);
    held.clear();
    await run(REST_FRAMES);
    expect(await getOut()).toBe(true);
    const stopped = runtime.inventory.vehicles.carried(id);
    expect(stopped?.moving).toBe(false);
    const from = new Vector3(...ORIGIN).multiplyScalar(scale.blockSize);
    const reached = new Vector3(...applyPose(stopped!.pose, from.toArray()));
    expect(reached.distanceTo(from)).toBeGreaterThan(1);

    await getIn(other);

    expect(runtime.inventory.vehicles.carried(id)).toEqual(stopped);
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

  it('is taken up with a passenger left in their seat, and does not start for the keys they hold', async () => {
    const fixture = driven();
    const { runtime, id, spike, run, held, drawn } = fixture;
    // As a load restores it: seated before the drive spike has ever taken the car.
    runtime.session.seat.sit(id);
    const passenger = changeSeat(fixture);
    await run(2);

    expect(runtime.session.seat.occupied?.fittingId).toBe(passenger);
    expect([spike.carContext, spike.driving]).toEqual(['seated', false]);

    held.add(DRIVE_KEYS.starter);
    await run(60);
    spike.handleAction('drive.gear.1');
    held.add(DRIVE_KEYS.throttle);
    await run(90);
    expect(runtime.inventory.vehicles.carried(id)).toEqual({ pose: IDENTITY_POSE, moving: false });
    expect(strayOf(drawn()!, IDENTITY_POSE)).toBeLessThan(UNMOVED);
  });

  it('drops the lap being recorded when the driver moves over', async () => {
    /** How many laps there are to save once the record key is pressed again, after `overAndBack` moves or not. */
    const laps = async (overAndBack: boolean): Promise<number> => {
      const fixture = driven();
      const { id, spike, run, getIn, offered } = fixture;
      await getIn(id);
      spike.toggleRecording();
      // The lap starts with the car set down a little above the ground, and nobody moves over until it rests.
      await run(REST_FRAMES * 2);
      if (overAndBack) {
        changeSeat(fixture);
        await run(2);
        changeSeat(fixture);
        await run(2);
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
    const { runtime, id, run, held, drawn, getIn } = fixture;
    await getIn(id);
    await driveOff(fixture, 60);
    held.delete(DRIVE_KEYS.throttle);
    held.add(DRIVE_KEYS.brake);
    await run(REST_FRAMES * 2);
    held.delete(DRIVE_KEYS.brake);
    await run(REST_FRAMES);
    changeSeat(fixture);
    await run(2);
    const stood = strayOf(hullOf(drawn()!), IDENTITY_POSE);

    held.add(DRIVE_KEYS.throttle);
    await run(90);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE)).toBeCloseTo(stood, 1);

    held.delete(DRIVE_KEYS.throttle);
    changeSeat(fixture);
    await run(2);
    // No starter: the engine that was running still is.
    held.add(DRIVE_KEYS.throttle);
    await run(90);
    expect(runtime.inventory.vehicles.carried(id)?.moving).toBe(true);
    expect(strayOf(hullOf(drawn()!), IDENTITY_POSE) - stood).toBeGreaterThan(1);
  });
});

it('draws no collision wireframe until it is asked for, then draws it at once', async () => {
  const { id, spike, run, scene, getIn } = driven();
  const shownLines = (): number[] =>
    scene.children.flatMap((child) =>
      child instanceof LineSegments && child.visible ? [child.geometry.drawRange.count] : [],
    );
  await getIn(id);

  expect(spike.wireframe).toBe(false);
  expect(shownLines()).toEqual([]);
  spike.toggleWireframe();
  await run(1);

  expect(shownLines().length).toBeGreaterThan(0);
  expect(shownLines().every((count) => count > 0 && Number.isFinite(count))).toBe(true);
});
