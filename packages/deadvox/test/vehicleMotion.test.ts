import { actionText } from '@skelly/engine/input';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import type { Item } from '@skelly/engine/internal/core/items.ts';
import type {
  MotionStepRequest,
  MovingBuild,
  VehicleMotionPort,
} from '@skelly/engine/internal/core/vehicleMotionPort.ts';
import { vehicleOpeningPlan } from '@skelly/engine/internal/core/vehicleOpening.ts';
import type { BodyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import type { DriveKeys } from '@skelly/engine/internal/game/driverControls.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { carModelOf, copyVehicleWorkPlacement, driverSeatOf } from '@skelly/engine/vehicles';
import { BlockEntities, CHUNK, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { registry, SEAT_BUILDS } from './seatBuildFixtures.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
const { blockSize } = scale;
const SOLID = registry.blocks.findIndex((block) => block.solid);
const ORIGIN: Vec3 = [8, 1, 8];
const STEP = 1 / 60;
const { stillMoving } = actionText(registry).vehicleParts;
const NONE: DriveKeys = { throttle: false, brake: false, left: false, right: false, starter: false };
/** The scripted car's pull and braking, in metres a second a second. */
const PULL = 6;
const BRAKING = 10;

/** A build's kit stowed in a slot of one of its parts, in reach from outside. */
const slottedKit = (inventory: Inventory, id: number): Item | undefined =>
  inventory.vehicles
    .get(id)!
    .fittings.filter(({ behind }) => behind === undefined)
    .flatMap(({ item }) =>
      (item.pockets ?? []).flatMap((pocket, index) =>
        registry.items.get(item.type)?.container?.pockets[index]?.slot === undefined ? [] : pocket,
      ),
    )[0]?.item;

const openingOf = (inventory: Inventory, id: number) =>
  inventory.vehicles.get(id)!.fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.opening);

/** A build a driver can sit in that has both a part that opens and kit in a slot. */
const STOWED_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  return driverSeatOf(registry, probe.vehicles.get(id)!) && openingOf(probe, id) && slottedKit(probe, id);
})!;

/** A build a driver can sit in that has a low range, which one key press changes into and another out of. */
const LOW_RANGE_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  const vehicle = probe.vehicles.get(id)!;
  return driverSeatOf(registry, vehicle) && carModelOf(registry, vehicle).drive?.lowRange !== undefined;
})!;

/**
 * Stands in for the physics: a car that runs along -z, pulled by the throttle and stopped by the brakes. What a case
 * scripts is in `script`; what the owner did with the port is in the logs.
 */
const scriptedPort = () => {
  const script = {
    /** Metres a second the car moves on its own, whatever is held. */
    roll: 0,
    /** Metres the car shakes to and fro, step about. */
    tremble: 0,
    heldUp: (_pose: BodyPose): boolean => true,
    /** Run on each step the owner takes. */
    onStep: (_request: MotionStepRequest): void => undefined,
  };
  const activations: { build: MovingBuild; pose: BodyPose }[] = [];
  const steps: { request: MotionStepRequest; pose: BodyPose; heldUp: boolean; low: boolean | undefined }[] = [];
  let car: { pose: BodyPose; speed: number; steps: number; wheels: number } | undefined;
  const port: VehicleMotionPort = {
    contactModel: 'scripted',
    activate(build, pose) {
      activations.push({ build, pose });
      car = { pose, speed: 0, steps: 0, wheels: build.car.wheels.length };
    },
    step(request) {
      const { input, stepSimSeconds } = request;
      const at = car!;
      at.steps += 1;
      script.onStep(request);
      at.speed = input.handbrake
        ? 0
        : Math.max(0, at.speed + (input.throttle * PULL - input.brake * BRAKING) * stepSimSeconds);
      const shake = script.tremble * (at.steps % 2 === 0 ? -1 : 1);
      const { position, rotation } = at.pose;
      const velocity = { x: 0, y: 0, z: -(at.speed + script.roll) };
      at.pose = { rotation, position: { ...position, z: position.z + velocity.z * stepSimSeconds } };
      const pose = { rotation, position: { ...at.pose.position, z: at.pose.position.z + shake } };
      const heldUp = script.heldUp(pose);
      steps.push({ request, pose, heldUp, low: request.powertrain?.state().low });
      return { pose, velocity, heldUp, wheels: [] };
    },
    wheelSpeeds: () => new Array<number>(car!.wheels).fill(0),
    snapshot: () => ({ pose: car!.pose, speed: car!.speed, steps: car!.steps }),
    restore(state) {
      car = { ...car!, ...(state as { pose: BodyPose; speed: number; steps: number }) };
    },
    groundNeeded({ position }) {
      const column = (metres: number) => Math.floor(metres / blockSize / CHUNK);
      return [[column(position.x), column(position.z)]];
    },
    release() {
      car = undefined;
    },
  };
  return { port, script, activations, steps };
};

const floorWorld = (): World => {
  const world = new World();
  for (let cx = -1; cx <= 1; cx++) {
    for (let cz = -4; cz <= 1; cz++) {
      const floor = new Chunk(cx, 0, cz);
      for (let x = 0; x < CHUNK; x++) {
        for (let z = 0; z < CHUNK; z++) {
          floor.set(x, 0, z, SOLID);
        }
      }
      world.addChunk(floor);
      world.addChunk(new Chunk(cx, 1, cz));
    }
  }
  return world;
};

const fixture = ({ restore, blueprint = SEAT_BUILDS.doored }: { restore?: SaveSnapshot; blueprint?: string } = {}) => {
  const scripted = scriptedPort();
  const world = floorWorld();
  const hands = {
    keys: NONE,
    /** Run on each player tick, before what it samples is read. */
    onPlayerTick: (): void => undefined,
    published: (_cx: number, _cz: number): boolean => true,
  };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 3,
    start: 43_200,
    spawn: [ORIGIN[0] + 6, 1, ORIGIN[2] + 3],
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    ready: () => true,
    terrainDestruction: {
      terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })),
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    },
    vehicleMotion: { port: scripted.port, columnPublished: (cx, cz) => hands.published(cx, cz) },
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
      sampleAtPlayerTick: (_tick, live) => {
        hands.onPlayerTick();
        return { ...live, drive: hands.keys };
      },
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
    ...(restore ? { restore } : {}),
  });
  session.sim.paused = false;
  const { inventory } = session;
  const id = restore
    ? restore.world.vehicleMotion!.vehicleId
    : inventory.registerVehicle({ blueprint, placementKey: 'motion', origin: ORIGIN, facing: 'n' });
  const run = (seconds: number, eachStep?: () => void): void => {
    for (let step = 0; step < Math.round(seconds / STEP); step++) {
      session.frame(STEP);
      eachStep?.();
    }
  };
  const hold = (keys: Partial<DriveKeys>): void => {
    hands.keys = { ...NONE, ...keys };
  };
  const seat = (): void => {
    if (session.seat.sit(id) !== 'seated') {
      throw new Error('The fixture could not seat the driver');
    }
    run(STEP * 2);
  };
  /** Seats the driver and drives off, throttle held, for `seconds`. */
  const driveOff = (seconds = 1): void => {
    seat();
    hold({ throttle: true });
    run(seconds);
    if (!moving()) {
      throw new Error('The fixture car did not drive off');
    }
  };
  const moving = (): boolean => inventory.vehicles.carried(id)?.moving === true;
  const carried = () => inventory.vehicles.carried(id)!;
  const snapshot = () => session.snapshot({ worldId: 'motion-fixture', characterId: 'motion-character' });
  const die = (): void => {
    session.sim.hurt(10_000, 'fixture', true);
    if (!session.sim.dead) {
      throw new Error('The fixture driver did not die');
    }
  };
  return {
    ...scripted,
    session,
    world,
    inventory,
    id,
    hands,
    run,
    hold,
    seat,
    driveOff,
    moving,
    carried,
    snapshot,
    die,
  };
};

const reload = async (snapshot: SaveSnapshot): Promise<SaveSnapshot> =>
  (
    await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    })
  ).snapshot as SaveSnapshot;

/** The topmost cell near the build's origin that bodies may not enter, which above the floor is the parked car's roof. */
const highestSolid = (solid: (x: number, y: number, z: number) => boolean): Vec3 => {
  for (let y = 20; y > 0; y--) {
    for (let x = ORIGIN[0] - 8; x <= ORIGIN[0] + 8; x++) {
      for (let z = ORIGIN[2] - 8; z <= ORIGIN[2] + 8; z++) {
        if (solid(x, y, z)) {
          return [x, y, z];
        }
      }
    }
  }
  throw new Error('No parked car stands near its origin');
};

describe('a car never reads ground that is not there', () => {
  it('holds a driver who sits and throttles within one frame until the ground is published, then drives', () => {
    const f = fixture();
    f.hands.published = () => false;
    f.hold({ throttle: true });
    let seated = false;
    f.hands.onPlayerTick = () => {
      if (!seated) {
        seated = f.session.seat.sit(f.id) === 'seated';
      }
    };
    const began = f.session.sim.time;

    f.session.frame(STEP * 6);

    expect(seated).toBe(true);
    expect(f.activations).toHaveLength(0);
    expect(f.session.sim.time - began).toBeLessThan(STEP * 3);

    f.hands.published = () => true;
    f.run(0.5);
    expect(f.steps.length).toBeGreaterThan(0);

    // A moving car waits too, and goes on once its ground arrives.
    f.hands.published = () => false;
    const [at, taken] = [f.session.sim.time, f.steps.length];
    f.run(0.5);
    expect([f.session.sim.time, f.steps.length]).toEqual([at, taken]);
    f.hands.published = () => true;
    f.run(0.5);
    expect(f.steps.length).toBeGreaterThan(taken);
  });

  it('runs the same trace whenever its columns are published', () => {
    const drive = (published: (step: number) => boolean) => {
      const f = fixture();
      let frame = 0;
      f.hands.published = () => published(frame);
      f.seat();
      f.hold({ throttle: true });
      while (f.steps.length < 90) {
        frame += 1;
        f.session.frame(STEP);
      }
      return f.steps.slice(0, 90).map(({ request, pose }) => ({ input: request.input, pose }));
    };

    expect(drive((frame) => frame % 7 > 3)).toEqual(drive(() => true));
  });
});

describe('when a car starts and when it rests', () => {
  it('stands through steering and a handbrake, starts on the throttle from where it parked, on the next step', () => {
    const f = fixture();
    f.seat();
    f.session.drive.press('drive.handbrake');
    f.hold({ left: true });
    f.run(1);
    expect(f.activations).toHaveLength(0);

    f.session.drive.press('drive.handbrake');
    f.hold({ throttle: true });
    f.run(1);
    expect(f.activations).toHaveLength(1);
    f.hold({ brake: true });
    f.run(1);
    f.hold({});
    f.run(2);
    expect(f.moving()).toBe(false);
    const parkedAt = f.steps.at(-1)!.pose.position;

    f.hold({ throttle: true });
    f.run(STEP * 2);

    expect(f.activations).toHaveLength(2);
    const { position } = f.activations[1]!.pose;
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(position[axis]).toBeCloseTo(parkedAt[axis], 6);
    }
  });

  it('parks a car trembling on its handbrake, and only then lets the driver out', () => {
    const f = fixture();
    f.driveOff();
    f.script.tremble = 0.005;
    f.session.drive.press('drive.handbrake');
    f.hold({});
    f.run(0.5);
    expect(f.moving()).toBe(true);
    expect(f.session.seat.leave()).not.toBe('left');

    f.run(1.5);
    expect(f.moving()).toBe(false);
    f.run(2);
    expect(f.moving()).toBe(false);
    expect(f.activations).toHaveLength(1);
    f.session.seat.door();
    f.run(3);
    expect(f.session.seat.leave()).toBe('left');
  });

  it('keeps a car rolling slowly moving for as long as its living driver sits in it', () => {
    const f = fixture();
    f.driveOff();
    f.script.roll = 0.05;
    f.session.drive.press('drive.handbrake');
    f.hold({});

    f.run(12);

    expect(f.moving()).toBe(true);
  });

  it('gives each held key to one physics step, the one after the player tick that sampled it', () => {
    const f = fixture();
    f.driveOff(0.5);
    f.hold({ brake: true });
    let sampledAt: number | undefined;
    let steppedAt: number | undefined;
    f.hands.onPlayerTick = () => {
      if (sampledAt === undefined) {
        sampledAt = f.session.sim.time;
        f.hands.keys = { ...NONE, starter: true };
      } else {
        f.hands.keys = NONE;
      }
    };
    const taken = f.steps.length;
    f.script.onStep = ({ input }) => {
      if (input.starter) {
        steppedAt ??= f.session.sim.time;
      }
    };

    f.run(0.25);

    expect(f.steps.slice(taken).filter(({ request }) => request.input.starter)).toHaveLength(1);
    expect(steppedAt! - sampledAt!).toBeGreaterThan(STEP / 2);
  });

  it('takes one press of a command once', () => {
    const f = fixture({ blueprint: LOW_RANGE_BUILD });
    f.seat();
    f.session.drive.press('drive.range');

    f.run(0.5);

    expect(f.steps.length).toBeGreaterThan(1);
    expect(f.steps.filter(({ low }) => !low)).toEqual([]);
  });
});

describe('a moving car does not change', () => {
  it('refuses its door, its parts and its slotted kit until it rests', () => {
    const f = fixture({ blueprint: STOWED_BUILD });
    const { inventory, id } = f;
    const door = openingOf(inventory, id)!;
    const { fittings, sites } = inventory.vehicles.get(id)!;
    const serviced = fittings.find(
      (fitting) =>
        sites.find((site) => site.id === fitting.id)?.service ??
        registry.items.get(fitting.item.type)?.vehicle?.service,
    )!;
    const slotted = slottedKit(inventory, id)!;
    const refusals = () => {
      const opening = vehicleOpeningPlan(inventory, id, door.id);
      const kit = inventory.plan(slotted, { kind: 'hand', side: 'left' });
      return [
        opening.ok ? undefined : opening.reason,
        inventory.vehiclePlacementRefusal(
          id,
          { id: serviced.id, ...copyVehicleWorkPlacement(serviced) },
          serviced.item.uid,
        ),
        kit.ok ? undefined : kit.reason,
      ];
    };
    f.driveOff();
    expect(refusals()).toEqual([stillMoving, stillMoving, stillMoving]);

    f.hold({ brake: true });
    f.run(1);
    f.hold({});
    f.run(2);
    expect(f.moving()).toBe(false);
    expect(refusals()).not.toContain(stillMoving);
  });

  it('refuses to compress time while it moves, and starts no car while time is compressed', () => {
    const f = fixture();
    f.seat();
    expect(f.session.sim.compress()).toEqual({ ok: true });
    f.hold({ throttle: true });
    f.run(0.5);
    expect(f.activations).toHaveLength(0);

    f.session.sim.compression.stop();
    f.run(1);
    expect(f.moving()).toBe(true);
    expect(f.session.sim.compress()).toEqual({ ok: false, reason: stillMoving });
  });

  it('drops the wall a parked car held up once it drives off', () => {
    const f = fixture();
    const [x, y, z] = highestSolid(f.session.physicalSolid);
    const wall = [1, 2, 3, 4, 5].map((up): Vec3 => [x, y + up, z]);
    for (const [wx, wy, wz] of wall) {
      f.world.setBlock(wx, wy, wz, SOLID);
      f.world.support.markPlaced([wx, wy, wz]);
    }
    const standing = () => wall.filter((cell) => f.world.getBlock(...cell) === SOLID).length;
    f.run(1);
    expect(standing()).toBe(wall.length);

    f.driveOff(2);
    f.run(1);

    expect(standing()).toBe(0);
  });
});

describe('a car whose driver is gone', () => {
  /** Metres the body stands from the car's port pose along the way it drives. */
  const lead = (f: ReturnType<typeof fixture>): number =>
    f.session.body.pos[2] * blockSize - f.steps.at(-1)!.pose.position.z;

  it('drives on with nothing held, the body in its seat, and parks after ten seconds if still held up', () => {
    const f = fixture();
    f.driveOff();
    f.script.roll = 1;
    f.run(STEP);
    const seated = lead(f);
    const taken = f.steps.length;
    f.die();

    f.run(9.5, () => expect(lead(f)).toBeCloseTo(seated, 6));
    expect(f.moving()).toBe(true);
    expect(f.session.seat.occupied).toBeDefined();
    f.run(1);

    expect(f.moving()).toBe(false);
    expect(f.session.seat.occupied).toBeUndefined();
    const after = f.steps.slice(taken);
    expect(after.filter(({ request }) => request.input.throttle > 0 || request.input.brake > 0)).toEqual([]);
    expect(lead(f)).toBeCloseTo(seated, 6);
    const parked = f.carried().pose.translation;
    f.run(1);
    expect(f.carried().pose.translation).toEqual(parked);
  });

  it('parks a car still falling at the last pose something held it up', () => {
    const f = fixture();
    f.driveOff();
    f.script.roll = 1;
    f.script.heldUp = () => f.session.sim.dead === undefined;
    f.run(STEP);
    f.die();
    const held = f.steps.findLast(({ heldUp }) => heldUp)!.pose.position.z;

    f.run(11);

    expect(f.moving()).toBe(false);
    const before = f.activations[0]!.pose.position.z;
    expect(f.carried().pose.translation[2]).toBeCloseTo(held - before, 6);
  });

  it('ends the seat of a dead driver at once in a car at rest', () => {
    const f = fixture();
    f.seat();
    f.die();
    f.run(STEP * 2);

    expect(f.session.seat.occupied).toBeUndefined();
  });
});

describe('a save taken while a car moves', () => {
  it('continues as the run it was taken from', async () => {
    const f = fixture();
    f.driveOff();
    const saved = await reload(f.snapshot());
    const loaded = fixture({ restore: saved });
    loaded.hold({ throttle: true });
    const taken = f.steps.length;

    f.run(1);
    loaded.run(1);

    const trace = (steps: typeof f.steps) => steps.map(({ request, pose }) => ({ input: request.input, pose }));
    expect(loaded.steps.length).toBeGreaterThan(0);
    expect(trace(loaded.steps)).toEqual(trace(f.steps.slice(taken)));
    expect(loaded.session.body.pos).toEqual(f.session.body.pos);
    expect(loaded.carried()).toEqual(f.carried());
  });

  it('is refused when it has lost the motion, or holds a pose that is no pose', async () => {
    const f = fixture();
    f.driveOff();
    const saved = await reload(f.snapshot());
    const motion = saved.world.vehicleMotion!;
    const { vehicleMotion: _dropped, ...world } = saved.world;
    const damaged: SaveSnapshot[] = [
      { ...saved, world },
      {
        ...saved,
        world: {
          ...saved.world,
          vehicleMotion: { ...motion, pose: { ...motion.pose, rotation: { x: 0, y: 0, z: 0, w: 2 } } },
        },
      },
    ];

    await Promise.all(
      damaged.map((snapshot) => expect(async () => fixture({ restore: await reload(snapshot) })).rejects.toThrow()),
    );
  });
});
