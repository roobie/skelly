import { actionText } from '@skelly/engine/input';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { CONSUMABLE_SLOT } from '@skelly/engine/internal/core/consumable.ts';
import { swapConsumable, unloadConsumable } from '@skelly/engine/internal/core/consumableSlot.ts';
import type { Item } from '@skelly/engine/internal/core/items.ts';
import { playerTuning } from '@skelly/engine/internal/core/playerTuning.ts';
import { fuelTanksOf } from '@skelly/engine/internal/core/vehicleFuel.ts';
import type {
  MotionStepRequest,
  MovingBuild,
  VehicleMotionPort,
  Velocity,
} from '@skelly/engine/internal/core/vehicleMotionPort.ts';
import { vehicleOpeningPlan } from '@skelly/engine/internal/core/vehicleOpening.ts';
import type { BodyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { DOOR_ACTION } from '@skelly/engine/internal/game/doorAction.ts';
import type { DriveKeys } from '@skelly/engine/internal/game/driverControls.ts';
import { Inventory, type TickResult, weightOf } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, SessionRestoreError } from '@skelly/engine/session';
import { carModelOf, copyVehicleWorkPlacement, driverSeatOf, seatRoute, VehicleParts } from '@skelly/engine/vehicles';
import { BlockEntities, CHUNK, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { createDriver } from '@skelly/presentation/internal/presentation/driver.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { createRapierPort, type RapierPort, type RapierPortState } from '../src/vehicleMotion/rapierPort.ts';
import { simulationTerrainSource } from '../src/vehicleMotion/terrainSource.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { registerFuelled } from './fixtures/fuelledVehicle.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { registry, SEAT_BUILDS } from './seatBuildFixtures.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';
import { loadSolver } from './vehicleRapierSupport.ts';
import { api, GRAVITY } from './vehicleTestSupport.ts';

const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
const { blockSize } = scale;
const SOLID = registry.blocks.findIndex((block) => block.solid);
const ORIGIN: Vec3 = [8, 1, 8];
const STEP = 1 / 60;
const DAMAGE_MESSAGES = [/without its motion/, /Invalid moving vehicle rotation/];
const { stillMoving } = actionText(registry).vehicleParts;
const NONE: DriveKeys = { throttle: false, brake: false, left: false, right: false, starter: false };
/** The scripted car's pull and braking, in metres a second a second. */
const PULL = 6;
const BRAKING = 10;

/** A build's kit stowed in a slot of one of its parts, in reach from outside; a filled vessel first. */
const slottedKit = (inventory: Inventory, id: number): Item | undefined => {
  const stowed = inventory.vehicles
    .get(id)!
    .fittings.filter(({ behind }) => behind === undefined)
    .flatMap(({ item }) =>
      (item.pockets ?? []).flatMap((pocket, index) =>
        registry.items.get(item.type)?.container?.pockets[index]?.slot === undefined ? [] : pocket,
      ),
    )
    .map(({ item }) => item);
  return stowed.find(({ liquidContents }) => liquidContents?.kind === 'filled') ?? stowed[0];
};

const openingOf = (inventory: Inventory, id: number) =>
  inventory.vehicles.get(id)!.fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.opening);

/** A build a driver can sit in that has both a part that opens and kit in a slot. */
const STOWED_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  return driverSeatOf(registry, probe.vehicles.get(id)!) && openingOf(probe, id) && slottedKit(probe, id);
})!;

const slottedType = (() => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({
    blueprint: STOWED_BUILD,
    placementKey: 'motion.probe',
    origin: ORIGIN,
    facing: 'n',
  });
  return slottedKit(probe, id)!.type;
})();

/** A build a driver can sit in that carries liquid in a slot. */
const CAN_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  return driverSeatOf(registry, probe.vehicles.get(id)!) && slottedKit(probe, id)?.liquidContents?.kind === 'filled';
})!;

/** A build a driver can sit in that has a low range, which one key press changes into and another out of. */
const LOW_RANGE_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  const vehicle = probe.vehicles.get(id)!;
  return driverSeatOf(registry, vehicle) && carModelOf(registry, vehicle).drive?.lowRange !== undefined;
})!;

/** A build a driver can sit in whose clutch a driver sees: a box they shift by hand. */
const MANUAL_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  const vehicle = probe.vehicles.get(id)!;
  return driverSeatOf(registry, vehicle) && carModelOf(registry, vehicle).drive?.gearbox?.shift === 'manual';
})!;

const factorySpaceOf = (inventory: Inventory, id: number): Item | undefined =>
  inventory.vehicles.get(id)!.fittings.find(({ item }) => item.cargo !== undefined)?.item;

/** A build a driver can sit in that comes with a cargo space. */
const CARGO_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  return driverSeatOf(registry, probe.vehicles.get(id)!) && factorySpaceOf(probe, id);
})!;

/** A fitted container of build `id` that holds things outside any slot, open to reach, and that pocket. */
const looseContainer = (inventory: Inventory, id: number): readonly [Item, number] | undefined =>
  inventory.vehicles
    .get(id)!
    .fittings.filter(({ behind }) => behind === undefined)
    .flatMap(({ item }) =>
      (registry.items.get(item.type)?.container?.pockets ?? []).flatMap(({ slot }, pocket) =>
        slot === undefined ? [[item, pocket] as const] : [],
      ),
    )[0];

/** A new item of the heaviest type `pocket` of `owner` takes, so that emptying it shows in how the build drives. */
const heaviestFor = (inventory: Inventory, owner: Item, pocket: number): Item => {
  const [heaviest] = [...registry.items.values()]
    // A paper map is made only with the ground it covers.
    .filter(({ vehicle, paperMap }) => !(vehicle || paperMap))
    .map(({ id }) => inventory.create(id, 1))
    .filter((item) => inventory.planAdd(item, { kind: 'pocket', owner, pocket }).ok)
    .sort((a, b) => weightOf(registry, b) - weightOf(registry, a));
  return heaviest!;
};

/** A build a driver can sit in with a container of its own in reach. */
const LOCKER_BUILD = [...registry.vehicleBlueprints.keys()].find((blueprint) => {
  const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
  return driverSeatOf(registry, probe.vehicles.get(id)!) && looseContainer(probe, id);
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
    /** Whether the car's solver finds no room for a shape offered under way. */
    refusesShape: false,
    /** Run on each step the owner takes. */
    onStep: (_request: MotionStepRequest): void => undefined,
  };
  const activations: { build: MovingBuild; pose: BodyPose }[] = [];
  const steps: { request: MotionStepRequest; pose: BodyPose; heldUp: boolean; low: boolean | undefined }[] = [];
  const asked: Velocity[] = [];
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
    reshape: () => (script.refusesShape ? 'inTheWay' : undefined),
    wheelSpeeds: () => new Array<number>(car!.wheels).fill(0),
    snapshot: () => ({ pose: car!.pose, speed: car!.speed, steps: car!.steps }),
    restore(state) {
      car = { ...car!, ...(state as { pose: BodyPose; speed: number; steps: number }) };
    },
    groundNeeded({ position }, velocity) {
      asked.push(velocity);
      const column = (metres: number) => Math.floor(metres / blockSize / CHUNK);
      return [[column(position.x), column(position.z)]];
    },
    release() {
      car = undefined;
    },
  };
  return { port, script, activations, steps, asked };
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

const fixture = ({
  restore,
  blueprint = SEAT_BUILDS.doored,
  content = registry,
  solver = false,
  onPort,
  spawn = [ORIGIN[0] + 6, 1, ORIGIN[2] + 3],
  onHandlingOutcomes,
}: {
  spawn?: Vec3;
  onHandlingOutcomes?: (result: TickResult) => void;
  restore?: SaveSnapshot;
  blueprint?: string;
  content?: typeof registry;
  /** The game's own physics in place of the scripted port. */
  solver?: boolean;
  /** Told the port before the session is made, which a session that refuses its save never returns. */
  onPort?: (port: VehicleMotionPort) => void;
} = {}) => {
  const scripted = scriptedPort();
  const world = floorWorld();
  const realPort = () => {
    const real = createRapierPort({
      api,
      registry: content,
      source: simulationTerrainSource({ terrain: world, blocks: content.blocks, blockSize, minCy: 0 }),
      gravity: GRAVITY,
    });
    onTestFinished(() => real.release());
    return real;
  };
  const port = solver ? realPort() : scripted.port;
  onPort?.(port);
  const hands = {
    keys: NONE,
    /** Run on each player tick, before what it samples is read. */
    onPlayerTick: (): void => undefined,
    /** Run on each actor tick, which comes before the vehicle's step at the same moment. */
    onActorTick: (): void => undefined,
    published: (_cx: number, _cz: number): boolean => true,
  };
  const session = createSession({
    registry: content,
    actorFigureFiles: stackActorFigureFiles(content),
    aroundActorTick: { begin: () => hands.onActorTick(), end: () => undefined },
    world,
    scale,
    seed: 3,
    start: 43_200,
    spawn,
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    ready: () => true,
    terrainDestruction: {
      terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })),
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    },
    vehicleMotion: { port, columnPublished: (cx, cz) => hands.published(cx, cz) },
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
    ...(onHandlingOutcomes ? { onHandlingOutcomes } : {}),
    ...(restore ? { restore } : {}),
  });
  session.sim.paused = false;
  const { inventory } = session;
  const id = restore
    ? // A parked build saves no motion, and the fixture registers only the one.
      (restore.world.vehicleMotion?.vehicleId ?? [...inventory.vehicles.records][0]![0])
    : registerFuelled(inventory, { blueprint, placementKey: 'motion', origin: ORIGIN, facing: 'n' });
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

  it('takes one step for each ground check when a halt leaves a step due', () => {
    const f = fixture();
    f.driveOff();
    const log: ('check' | 'step')[] = [];
    f.hands.published = () => {
      log.push('check');
      return true;
    };
    f.script.onStep = () => log.push('step');
    f.hands.onActorTick = () => {
      if (!f.session.sim.dead) {
        f.die();
      }
    };

    f.run(0.25);

    expect(f.session.sim.dead).toBeDefined();
    expect(log).toContain('step');
    expect(log.join()).not.toContain('step,step');
  });

  it.each(['onPlayerTick', 'onActorTick'] as const)('drops the rest of a compressed frame hurt in %s', (tick) => {
    const f = fixture();
    expect(f.session.sim.compress()).toEqual({ ok: true });
    f.session.sim.compression.c = f.session.sim.compression.limits.cap;
    const began = f.session.sim.time;
    let hurtAt: number | undefined;
    f.hands[tick] = () => {
      if (hurtAt === undefined && f.session.sim.time - began >= 0.5) {
        hurtAt = f.session.sim.time;
        f.session.sim.hurt(5, 'fixture');
      }
    };

    f.session.frame(6);

    expect(hurtAt).toBeDefined();
    expect(f.session.sim.compression.active).toBe(false);
    expect(f.session.sim.time - hurtAt!).toBeLessThan(STEP * 2);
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

  // A replay has no ground check of its own: it plays back ground the recorded run had already waited for.
  it('replays the same trace without asking for ground', () => {
    const drive = (advance: 'frame' | 'frameReplay') => {
      const f = fixture();
      f.seat();
      f.hold({ throttle: true });
      let asked = 0;
      f.hands.published = () => {
        asked += 1;
        return advance === 'frame';
      };
      while (f.steps.length < 90) {
        f.session[advance](STEP);
      }
      return { asked, trace: f.steps.slice(0, 90).map(({ request, pose }) => ({ input: request.input, pose })) };
    };
    const live = drive('frame');
    const replayed = drive('frameReplay');

    expect(live.asked).toBeGreaterThan(0);
    expect(replayed).toEqual({ asked: 0, trace: live.trace });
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
    expect(f.session.seat.leave(ownDoorway(f.session))).not.toBe('left');

    f.run(1.5);
    expect(f.moving()).toBe(false);
    f.run(2);
    expect(f.moving()).toBe(false);
    expect(f.activations).toHaveLength(1);
    f.session.seat.door(ownDoorway(f.session));
    f.run(3);
    expect(f.session.seat.leave(ownDoorway(f.session))).toBe('left');
  });

  it('leaves a car where and how it stands when its driver gets into another and drives that', () => {
    const f = fixture();
    f.driveOff();
    f.session.drive.press('drive.handbrake');
    f.hold({});
    f.run(2);
    f.session.seat.door(ownDoorway(f.session));
    f.run(3);
    expect(f.session.seat.leave(ownDoorway(f.session))).toBe('left');
    const left = f.carried();
    expect(left?.moving).toBe(false);
    const other = f.inventory.registerVehicle({
      blueprint: SEAT_BUILDS.doored,
      placementKey: 'motion.other',
      origin: [ORIGIN[0] + 14, ORIGIN[1], ORIGIN[2]],
      facing: 'n',
    });

    expect(f.session.seat.sit(other)).toBe('seated');
    f.run(STEP * 2);
    f.hold({ throttle: true });
    f.run(1);

    expect(f.inventory.vehicles.carried(other)?.moving).toBe(true);
    expect(f.carried()).toEqual(left);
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

describe('a door closing where a car has driven to', () => {
  it('stays open and says a vehicle is in the way, though the car was placed clear of it', () => {
    const blueprint = SEAT_BUILDS.openCab;
    const probe = new Inventory(registry, undefined, new BlockEntities(registry, 1));
    const probed = probe.registerVehicle({ blueprint, placementKey: 'motion.probe', origin: ORIGIN, facing: 'n' });
    const seat = driverSeatOf(registry, probe.vehicles.get(probed)!)!.fittingId;
    const route = seatRoute(registry, probe.vehicles, blockSize, { vehicleId: probed, fittingId: seat, way: 0 });
    if (typeof route === 'string') {
      throw new Error(`The fixture build has no way in to its driver's seat: ${route}`);
    }
    const { outward } = route.sides[0]!;
    const placed = VehicleParts.of(registry, probe.vehicles, blockSize)
      .hullsOf(probed)
      .map(({ bounds }) => bounds);
    const front = Math.min(...placed.map(({ min }) => min[2]));
    // The scripted car runs along -z, so a door in front of it, in line with the driver's opening, lies in its way.
    const doorDef = [...registry.furniture.values()].find((def) => def.door && !def.door.hatch && !def.shape)!;
    const pos: Vec3 = [
      Math.floor((route.centre[0] - outward[0]) / blockSize),
      ORIGIN[1],
      Math.floor(front / blockSize) - doorDef.size[2],
    ];
    const beside = route.centre[0] / blockSize + outward[0];
    const failed: string[] = [];
    const f = fixture({
      blueprint,
      spawn: [beside, 1, (route.centre[2] / blockSize + pos[2]) / 2],
      onHandlingOutcomes: (result) => failed.push(...result.failed.map(({ reason }) => reason)),
    });
    const door = f.inventory.entities.add({ type: doorDef.id, pos, size: doorDef.size, facing: 'n' })!;
    f.inventory.entities.setOpen(door, true);
    expect(f.inventory.canReachEntity(door)).toBe(true);

    // Queued on foot; the handling still runs once the driver has got in and the car has rolled onto the door's place.
    const seconds = 1;
    f.session.queue.enqueueAction(DOOR_ACTION, 'fixture', seconds, { entityUid: door.uid, closing: true });
    expect(f.session.seat.enter(f.id, seat)).toBeUndefined();
    f.script.roll = 2;
    f.hold({ throttle: true });
    f.run(STEP * 2);
    f.hold({});
    f.run(seconds);

    expect(f.session.queue.jobs).toHaveLength(0);
    expect(f.moving()).toBe(true);
    expect(door.open).toBe(true);
    expect(failed).toEqual([registry.ui.get(fixtureIds.ui)!.doorCloseBlockedMessages.vehicle]);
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

  it('leaves a door as it was, and says why, where the car under way has no room for its new shape', () => {
    const failed: string[] = [];
    const f = fixture({ onHandlingOutcomes: (result) => failed.push(...result.failed.map(({ reason }) => reason)) });
    f.driveOff(0.2);
    f.script.refusesShape = true;
    const [closure] = f.session.seat.doorway(ownDoorway(f.session))!.closures;
    const before = f.inventory.vehicles.get(f.id);

    expect(f.session.seat.door(ownDoorway(f.session))).toBe('operating');
    f.run(3);

    expect(failed).toEqual([actionText(registry).vehicleParts.inTheWay.other]);
    expect(f.inventory.vehicles.get(f.id)).toBe(before);
    expect(f.inventory.vehicles.swingingAt(f.id, closure!, f.session.sim.time)).toBe(false);
  });

  it('starts with a door still swinging as it does with the door shut, and the door swings on', async () => {
    await loadSolver();
    const drive = (swinging: boolean) => {
      const f = fixture({ solver: true });
      f.seat();
      const door = openingOf(f.inventory, f.id)!;
      const { vehicles } = f.inventory;
      if (swinging) {
        vehicles.swingOpen(registry, f.id, { fittingId: door.id, open: true }, f.session.sim.time);
      }
      f.hold({ throttle: true });
      f.run(STEP * 2);
      const stillSwinging = vehicles.swingingAt(f.id, door.id, f.session.sim.time);
      f.run(2);
      return {
        stillSwinging,
        settled: !vehicles.swingingAt(f.id, door.id, f.session.sim.time),
        moving: f.moving(),
        pose: f.carried().pose,
      };
    };
    const shut = drive(false);
    const swung = drive(true);

    expect(swung).toMatchObject({ stillSwinging: true, settled: true, moving: true });
    expect(swung.pose).toEqual(shut.pose);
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

  it('drops the furniture and the pile resting on a parked car once it drives off', () => {
    const f = fixture();
    const [x, y, z] = highestSolid(f.session.physicalSolid);
    const roof: Vec3 = [x, y + 1, z];
    const crate = [...registry.furniture.values()].find(({ size }) => size.every((cells) => cells === 1))!;
    const piece = f.session.entities.add({ type: crate.id, pos: roof, size: [1, 1, 1], facing: 'n' });
    const item = f.inventory.create(slottedType, 1);
    const pileAt: Vec3 = [x, y + 2, z];
    expect(f.inventory.add(item, { kind: 'pile', pos: pileAt })).toBe(true);
    f.run(1);
    expect(f.session.entities.filling(...roof)).toBe(piece);
    expect(f.inventory.pileAt(pileAt)).toBeDefined();

    f.driveOff(2);
    f.run(1);

    expect(f.session.entities.filling(...roof)).toBeUndefined();
    expect(f.inventory.pileAt(pileAt)).toBeUndefined();
  });

  it('asks for ground by the way it is moving', () => {
    const f = fixture();
    f.driveOff();
    f.script.roll = 1;
    f.run(STEP * 2);

    expect(f.asked.at(-1)!.z).toBeLessThan(-1);
  });

  it('refuses to pour, take or draw anything in its slotted kit', () => {
    const f = fixture({ blueprint: CAN_BUILD });
    const { inventory, id } = f;
    const stowed = slottedKit(inventory, id)!;
    const held = inventory.create(stowed.type, 1);
    held.liquidContents = { kind: 'empty' };
    expect(inventory.add(held, { kind: 'hand', side: 'left' })).toBe(true);
    const { liquid } = stowed.liquidContents as { liquid: string };
    const reasons = () => {
      const plans = [
        inventory.planLiquidTransfer(stowed.uid, held.uid),
        inventory.planLiquidDraws([{ uid: stowed.uid, liquid, volumeMicrolitres: 1 }]),
        inventory.planLiquidReceipts([{ liquid, volumeMicrolitres: 1 }], {
          receivers: [{ liquid, uid: stowed.uid }],
        }),
      ];
      return plans.map((plan) => (plan.ok ? 'ok' : plan.reason));
    };
    f.seat();
    expect(reasons()).not.toContain('still-moving');

    f.hold({ throttle: true });
    f.run(1);

    expect(reasons()).toEqual(['still-moving', 'still-moving', 'still-moving']);
  });

  it('refuses whatever changes the weight of kit nested in its slotted kit', () => {
    // No shipped kit holds other items, so this content gives the build's stowed tool a pocket.
    const slotted = {
      ...registry.items.get(slottedType)!,
      container: { rigid: true, pockets: [{ grid: [8, 8], ripSimSeconds: 0 }] },
    };
    const content = { ...registry, items: new Map(registry.items).set(slottedType, slotted as never) };
    const f = fixture({ blueprint: STOWED_BUILD, content });
    const { inventory, id, session } = f;
    const owner = slottedKit(inventory, id)!;
    const device = inventory.create('flashlight', 1);
    const bandage = inventory.create('bandage', 1);
    inventory.fitSlot(device, CONSUMABLE_SLOT, inventory.create('aa_battery', 1));
    for (const item of [device, bandage]) {
      expect(inventory.add(item, { kind: 'pocket', owner, pocket: 0 })).toBe(true);
    }
    f.driveOff();

    const move = inventory.plan(bandage, { kind: 'hand', side: 'left' });
    expect(move.ok ? undefined : move.reason).toBe(stillMoving);
    expect(swapConsumable(inventory, device, device.slots![CONSUMABLE_SLOT]!, () => undefined)).toBe(stillMoving);
    expect(unloadConsumable(inventory, device, () => undefined)).toBe(stillMoving);
    expect(session.sim.actions.treatment!.validate('torso', bandage.uid, bandage.type)).toBe(stillMoving);
    const craft = session.sim.actions.craft!;
    expect(craft.admit({ kind: 'disassembly', source: bandage } as never, undefined as never)).toBe(stillMoving);
  });

  it('drives with its cargo’s weight, and lets nothing into or out of the cargo space while it moves', () => {
    const f = fixture({ blueprint: CARGO_BUILD });
    const { inventory, id, session } = f;
    const space = factorySpaceOf(inventory, id)!;
    const empty = carModelOf(registry, inventory.vehicles.get(id)!).massKg;
    const device = inventory.create('flashlight', 1);
    const bandage = inventory.create('bandage', 1);
    inventory.fitSlot(device, CONSUMABLE_SLOT, inventory.create('aa_battery', 1));
    for (const item of [device, bandage]) {
      expect(inventory.add(item, { kind: 'pocket', owner: space, pocket: 0 })).toBe(true);
    }
    const laden = carModelOf(registry, inventory.vehicles.get(id)!).massKg;
    expect(laden).toBeGreaterThan(empty);
    f.driveOff();
    const driverKg = playerTuning(registry).bodyMassKg + inventory.carriedWeight() / 1000;
    expect(f.activations.at(-1)!.build.car.massKg).toBeCloseTo(laden + driverKg, 9);

    const held = inventory.create('aa_battery', 1);
    expect(inventory.add(held, { kind: 'hand', side: 'left' })).toBe(true);
    for (const [item, target] of [
      [bandage, { kind: 'hand', side: 'right' }],
      [held, { kind: 'pocket', owner: space, pocket: 0 }],
    ] as const) {
      const move = inventory.plan(item, target);
      expect(move.ok ? undefined : move.reason).toBe(stillMoving);
    }
    expect(swapConsumable(inventory, device, held, () => undefined)).toBe(stillMoving);
    expect(unloadConsumable(inventory, device, () => undefined)).toBe(stillMoving);
    expect(session.sim.actions.treatment!.validate('torso', bandage.uid, bandage.type)).toBe(stillMoving);
    expect(
      session.sim.actions.craft!.admit({ kind: 'disassembly', source: bandage } as never, undefined as never),
    ).toBe(stillMoving);
    expect(inventory.fittingSourceRefusal(bandage)).toBe(stillMoving);
  });

  it('sets off with its driver and all they carry weighed at their seat', () => {
    const f = fixture();
    const vehicle = f.inventory.vehicles.get(f.id)!;
    const parked = carModelOf(registry, vehicle);
    const { hips } = driverSeatOf(registry, vehicle)!;
    const held = f.inventory.create(slottedType, 1);
    expect(f.inventory.add(held, { kind: 'hand', side: 'left' })).toBe(true);
    expect(f.inventory.carriedWeight()).toBeGreaterThan(0);

    f.driveOff();

    const { car } = f.activations.at(-1)!.build;
    const driverKg = playerTuning(registry).bodyMassKg + f.inventory.carriedWeight() / 1000;
    expect(car.massKg).toBeCloseTo(parked.massKg + driverKg, 9);
    car.centreOfMass.forEach((value, axis) => {
      expect(value).toBeCloseTo((parked.centreOfMass[axis]! * parked.massKg + hips[axis]! * driverKg) / car.massKg, 9);
    });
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

describe('what a drawing reads of a car', () => {
  beforeAll(async () => void (await loadSolver()));

  it('gives the pose at both ends of the last step and changes nothing', () => {
    const f = fixture();
    f.driveOff();
    f.run(STEP);
    const before = f.snapshot();

    const view = f.session.drive.view(f.id)!;

    expect(view.from.position.z).toBeGreaterThan(view.pose.position.z);
    expect(view.pose).toEqual(f.steps.at(-1)!.pose);
    expect(view.share).toBeGreaterThanOrEqual(0);
    expect(view.share).toBeLessThanOrEqual(1);
    expect(f.snapshot()).toEqual(before);
  });

  /** A run whose driver started the engine and got out, and another loaded from its save. */
  const leftRunning = async () => {
    const f = fixture({ solver: true });
    f.seat();
    f.hold({ starter: true });
    f.run(2);
    f.hold({});
    f.run(2);
    f.session.seat.door(ownDoorway(f.session));
    f.run(2);
    f.session.seat.leave(ownDoorway(f.session));
    f.run(STEP * 2);
    return [f, fixture({ solver: true, restore: await reload(f.snapshot()) })] as const;
  };

  /** The driver's side of a run, as the page makes it, drawing nowhere. */
  const driverOf = (f: ReturnType<typeof fixture>, ports: Partial<Parameters<typeof createDriver>[0]> = {}) =>
    createDriver({
      registry,
      blockSize,
      vehicles: f.inventory.vehicles,
      seat: f.session.seat,
      drive: f.session.drive,
      nowSimSeconds: () => f.session.sim.time,
      blockAt: () => SOLID,
      meshes: { carry: () => undefined },
      keyHeld: () => false,
      lookSensitivityRadiansPerPixel: 0.002,
      viewRadiusChunks: () => 2,
      admitted: () => true,
      keysRefused: () => false,
      ...ports,
    });

  const running = (f: ReturnType<typeof fixture>): boolean =>
    f.inventory.vehicles.driven(f.id)?.powertrain?.running === true;
  const startEngine = (f: ReturnType<typeof fixture>): void => {
    f.hold({ starter: true });
    f.run(2);
    f.hold({});
  };
  /** The seated driver works the door and gets out. */
  const getOut = (f: ReturnType<typeof fixture>): void => {
    const way = ownDoorway(f.session);
    f.session.seat.door(way);
    f.run(3);
    const left = f.session.seat.leave(way);
    if (left !== 'left') {
      throw new Error(`The driver did not get out: ${left}`);
    }
  };
  /** The driver gets back in and shuts the door behind them. */
  const getIn = (f: ReturnType<typeof fixture>): void => {
    f.seat();
    f.session.seat.door(ownDoorway(f.session));
    f.run(3);
  };

  /**
   * The seated driver drives a short way in first gear and brakes to a park. Returns how far across the ground the car
   * went in the second the throttle was held.
   */
  const driveAndPark = (f: ReturnType<typeof fixture>, whileDriving: () => void = () => undefined): number => {
    f.session.drive.press('drive.gear.1');
    const at = () => f.session.drive.view(f.id)!.pose.position;
    const from = at();
    f.hold({ throttle: true });
    f.run(1);
    const travelled = Math.hypot(at().x - from.x, at().z - from.z);
    whileDriving();
    f.hold({ brake: true });
    f.run(5);
    f.hold({});
    f.run(8);
    if (f.moving()) {
      throw new Error('The fixture car did not park');
    }
    return travelled;
  };
  /**
   * What a car under its engine covers in that second at the least: half a metre is a mere 1 m/s² from rest, while
   * the car stands on flat ground, where nothing rolls it, and settling moves it by less than its springs' travel.
   */
  const drivenMetres = 0.5;
  const parkedManual = () => {
    const f = fixture({ blueprint: MANUAL_BUILD, solver: true });
    f.seat();
    startEngine(f);
    driveAndPark(f);
    return f;
  };

  it('draws a wheel taken off a parked car and fitted back, without moving the car', () => {
    const f = parkedManual();
    let drawn = new Set<string>();
    const driver = driverOf(f, {
      meshes: {
        carry: (_id, carry) => {
          drawn = new Set(carry?.parts.keys());
        },
      },
    });
    // A rear wheel: the car keeps its steering without it.
    const wheel = carModelOf(registry, f.inventory.vehicles.get(f.id)!).wheels.find(({ steered }) => !steered)!
      .fittingId!;
    const fitting = f.inventory.vehicles.get(f.id)!.fittings.find(({ id }) => id === wheel)!;
    const target = { vehicleId: f.id, fittingId: wheel, itemUid: fitting.item.uid, placement: fitting };
    const drawsWheelDriving = (): { drew: boolean; travelled: number } => {
      let drew = false;
      const travelled = driveAndPark(f, () => {
        driver.advance();
        drew = drawn.has(wheel);
      });
      return { drew, travelled };
    };
    const before = drawsWheelDriving();
    expect(before.drew).toBe(true);
    expect(before.travelled).toBeGreaterThan(drivenMetres);

    for (const [work, fitted] of [
      [
        () =>
          f.inventory.vehicleTransfer({
            ...target,
            kind: 'remove',
            output: { kind: 'pile', pos: [ORIGIN[0] - 4, 1, ORIGIN[2] - 4] },
          }),
        false,
      ],
      [() => f.inventory.vehicleTransfer({ ...target, kind: 'install' }), true],
    ] as const) {
      getOut(f);
      const stood = f.carried().pose;
      expect(work()).toBeUndefined();
      f.run(1);

      expect(f.moving()).toBe(false);
      expect(f.carried().pose).toEqual(stood);
      getIn(f);
      // As a player finds it: the starter only if the engine is off.
      if (!running(f)) {
        startEngine(f);
      }
      const after = drawsWheelDriving();
      expect(after.drew).toBe(fitted);
      expect(after.travelled).toBeGreaterThan(drivenMetres);
    }
  });

  it('gives a parked car the driver’s steering and a clutch held out, without starting it off', () => {
    const f = parkedManual();
    const stood = f.carried().pose;
    expect(f.inventory.vehicles.driven(f.id)?.powertrain).toMatchObject({ running: true, gear: 1 });

    f.hold({ left: true });
    f.run(1);
    const view = f.session.drive.view(f.id)!;

    expect(view.input.steer).not.toBe(0);
    // In gear with its engine running and no throttle, an engaged clutch would stall it.
    expect(view.clutchEngagement).toBeLessThan(1);
    expect(f.moving()).toBe(false);
    expect(f.carried().pose).toEqual(stood);
  });

  it('sounds an engine left running from outside, after a load too', async () => {
    const quiet = fixture();
    const unstarted = driverOf(quiet);
    unstarted.advance();
    expect(unstarted.voices).toEqual([]);

    for (const run of await leftRunning()) {
      const driver = driverOf(run);
      driver.advance();
      expect(run.session.seat.occupied).toBeUndefined();
      expect(driver.voices).toMatchObject([{ occupied: false }]);
    }
  });

  it('works nothing from the seat while keys are refused, and still lets held keys up', () => {
    const f = fixture();
    f.seat();
    const pressed: string[] = [];
    const released: string[] = [];
    const driver = driverOf(f, {
      admitted: () => false,
      drive: {
        ...f.session.drive,
        press: (action) => pressed.push(action) > 0,
        release: (action) => released.push(action) > 0,
      },
    });
    expect(driver.handleAction('drive.handbrake')).toBe(true);
    driver.handleRelease('drive.throttle');

    expect(pressed).toEqual([]);
    expect(released).toContain('drive.throttle');
  });

  /** A seat of the fixture's build in reach of its wheel, with the player seated at the wheel. */
  const besideWheel = (f: ReturnType<typeof fixture>) => {
    const wheel = f.session.seat.occupied!.fittingId;
    const beside = f.inventory.vehicles
      .get(f.id)!
      .fittings.find(
        ({ id, item }) =>
          id !== wheel &&
          registry.items.get(item.type)?.vehicle?.capabilities.includes('seat') &&
          f.inventory.canReachVehicle(f.id, id),
      )!.id;
    return { wheel, beside };
  };

  it('gives a passenger their view, and leaves their look free at a speed that draws a driver’s back', () => {
    const f = fixture({ blueprint: SEAT_BUILDS.twoASide });
    f.seat();
    const { wheel, beside } = besideWheel(f);
    const atSpeed = () =>
      driverOf(f, {
        // The car as read, at speed.
        drive: {
          ...f.session.drive,
          view: (id) => {
            const read = f.session.drive.view(id);
            return read && { ...read, velocity: { x: 0, y: 0, z: -8 } };
          },
        },
      });
    /** How far a look turned from straight ahead to behind the seat has been drawn round after a while at speed. */
    const drawnBack = (driver: ReturnType<typeof atSpeed>): number => {
      driver.advance();
      driver.look(-1500, 0);
      f.run(STEP * 2);
      driver.advance();
      const turned = driver.detachedView!.yaw;
      f.run(1);
      driver.advance();
      return Math.abs(driver.detachedView!.yaw - turned);
    };

    expect(drawnBack(atSpeed()), 'at the wheel').toBeGreaterThan(0.1);
    expect(f.session.seat.move(f.id, wheel, beside)).toBeUndefined();
    const passengers = atSpeed();
    expect(drawnBack(passengers), 'beside it').toBeCloseTo(0);
    expect(passengers.seatAim).toBeDefined();
  });

  it('looks straight ahead after a move to another seat, and keeps the look through working a door', () => {
    const f = fixture({ blueprint: SEAT_BUILDS.twoASide });
    f.seat();
    const { wheel, beside } = besideWheel(f);
    const driver = driverOf(f);
    const yaw = (): number => {
      f.run(STEP * 2);
      driver.advance();
      return driver.detachedView!.yaw;
    };
    const ahead = yaw();
    driver.look(-700, 0);
    const turned = yaw();
    expect(Math.abs(turned - ahead)).toBeGreaterThan(1);

    const openParts = () => f.inventory.vehicles.get(f.id)!.fittings.flatMap(({ id, open }) => (open ? [id] : []));
    const openBefore = openParts();
    expect(f.session.seat.door(ownDoorway(f.session))).toBe('operating');
    f.run(3);
    expect(openParts(), 'the door has opened').not.toEqual(openBefore);
    expect(yaw(), 'after a door').toBeCloseTo(turned);

    expect(f.session.seat.move(f.id, wheel, beside)).toBeUndefined();
    expect(yaw(), 'in the other seat').toBeCloseTo(ahead);
  });

  it('forgets a change of range not yet acted on when the driver moves over', () => {
    /** Whether the range key still wakes the car, as a driver's asking does, with a move over and back where `over`. */
    const asked = (over: boolean): boolean => {
      const f = fixture({ blueprint: SEAT_BUILDS.twoASide });
      f.seat();
      const { wheel, beside } = besideWheel(f);
      driverOf(f).handleAction('drive.range');
      if (over) {
        expect(f.session.seat.move(f.id, wheel, beside)).toBeUndefined();
        f.run(STEP * 2);
        expect(f.session.seat.move(f.id, beside, wheel)).toBeUndefined();
      }
      f.run(0.5);
      return f.activations.length > 0;
    };

    expect(asked(false), 'still at the wheel').toBe(true);
    expect(asked(true), 'over and back').toBe(false);
  });
});

describe('a driver who cannot act', () => {
  it('works no door and gets out of no car while passed out, and a door job from before waits', () => {
    const f = fixture();
    f.seat();
    expect(f.session.seat.door(ownDoorway(f.session))).toBe('operating');
    f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    const reason = f.session.sim.body.actionRefusal;
    expect(reason).toBeDefined();
    f.run(2);
    expect(f.session.queue.jobs).toHaveLength(1);

    expect(f.session.seat.door(ownDoorway(f.session))).toEqual({ refusal: reason });
    expect(f.session.seat.leave(ownDoorway(f.session))).toEqual({ refusal: reason });
    expect(f.session.seat.occupied).toBeDefined();
    expect(f.session.queue.jobs).toHaveLength(1);
  });

  it('takes no key press while passed out or dead', () => {
    const f = fixture();
    f.seat();
    f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    expect(f.session.sim.body.unconscious).toBe(true);

    expect(f.session.drive.press('drive.handbrake')).toBe(false);
    f.die();
    expect(f.session.drive.press('drive.handbrake')).toBe(false);
    expect(f.inventory.vehicles.driven(f.id)?.handbrake ?? false).toBe(false);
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

const stepsUntilParked = (f: ReturnType<typeof fixture>): number => {
  let steps = 0;
  while (f.moving()) {
    if (steps > 60 / STEP) {
      throw new Error('The fixture car never parked');
    }
    f.session.frame(STEP);
    steps += 1;
  }
  return steps;
};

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

  it('keeps the steps of rest already counted', async () => {
    const f = fixture();
    f.driveOff();
    f.hold({ brake: true });
    f.run(1);
    f.hold({});
    f.run(0.5);
    expect(f.moving()).toBe(true);
    const loaded = fixture({ restore: await reload(f.snapshot()) });

    expect(stepsUntilParked(loaded)).toBe(stepsUntilParked(f));
  });

  it('keeps a dead driver’s time used and the last pose something held the car up', async () => {
    const falling = ({ script, session }: ReturnType<typeof fixture>) => {
      script.roll = 1;
      script.heldUp = () => session.sim.dead === undefined;
    };
    const f = fixture();
    f.driveOff();
    falling(f);
    f.run(STEP);
    f.die();
    f.run(4);
    const loaded = fixture({ restore: await reload(f.snapshot()) });
    falling(loaded);
    // The restored character is dead too.
    loaded.script.heldUp = () => false;

    expect(stepsUntilParked(loaded)).toBe(stepsUntilParked(f));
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
      damaged.map((snapshot, index) =>
        expect(async () => fixture({ restore: await reload(snapshot) })).rejects.toThrow(DAMAGE_MESSAGES[index]),
      ),
    );
  });
});

describe('a car on the game’s own physics', () => {
  beforeAll(async () => void (await loadSolver()));

  /** Where the point of the build that was parked at its origin now is, in metres. */
  const standsAt = (f: ReturnType<typeof fixture>) => {
    const { rotation: r, translation } = f.carried().pose;
    const from = ORIGIN.map((cell) => cell * blockSize);
    const axis = (row: number) =>
      r[row * 3]! * from[0]! + r[row * 3 + 1]! * from[1]! + r[row * 3 + 2]! * from[2]! + translation[row]!;
    return { x: axis(0), y: axis(1), z: axis(2) };
  };

  /** The cells the car itself blocks: solid to a body where the ground is not. */
  const carCells = (f: ReturnType<typeof fixture>): Vec3[] => {
    const cells: Vec3[] = [];
    const { x, z } = standsAt(f);
    const at = [Math.round(x / blockSize), Math.round(z / blockSize)] as const;
    for (let cx = at[0] - 10; cx <= at[0] + 10; cx++) {
      for (let cz = at[1] - 10; cz <= at[1] + 10; cz++) {
        for (let cy = 1; cy < 8; cy++) {
          if (f.session.physicalSolid(cx, cy, cz) && f.world.getBlock(cx, cy, cz) !== SOLID) {
            cells.push([cx, cy, cz]);
          }
        }
      }
    }
    return cells;
  };
  const kerbAt = (world: World, x: number): void => {
    for (let z = ORIGIN[2] - 4; z <= ORIGIN[2] + 8; z++) {
      world.setBlock(x, 1, z, SOLID);
    }
  };
  /** Ahead of the car's nose, which this build's facing puts towards +x. */
  const kerbX = ORIGIN[0] + 10;
  /** Starts the engine, drives the car up to a kerb and lets it come to rest against it. */
  const againstKerb = () => {
    const f = fixture({ solver: true });
    kerbAt(f.world, kerbX);
    f.seat();
    f.hold({ starter: true });
    f.run(2);
    f.hold({});
    f.session.drive.press('drive.gear.1');
    f.hold({ throttle: true });
    // Longer, and a laden car bounces off the kerb and rolls back out of reach of it.
    f.run(1.3);
    f.hold({});
    f.run(8);
    return f;
  };

  it('refuses a save whose solver state cannot be restored, keeping no world of it', async () => {
    const f = fixture({ solver: true });
    f.seat();
    f.hold({ starter: true });
    f.run(2);
    f.hold({});
    f.session.drive.press('drive.gear.1');
    f.hold({ throttle: true });
    f.run(1);
    expect(f.moving()).toBe(true);
    const snapshot = f.snapshot();
    // A handle of nothing: the solver's handles number what it holds from the smallest float up.
    const nothing = 100_000 * Number.MIN_VALUE;
    const damage: ((state: RapierPortState) => Partial<RapierPortState>)[] = [
      () => ({ solver: 'AAAA' }),
      () => ({ body: nothing }),
      ({ colliders }) => ({ colliders: colliders.map(() => nothing) }),
      ({ terrain }) => ({ terrain: { ...terrain, voxels: nothing } }),
      ({ terrain }) => ({
        terrain: { ...terrain, pieces: terrain.pieces.map(({ box }) => ({ box, colliders: [nothing] })) },
      }),
    ];
    const saved = await reload(snapshot);
    const motion = saved.world.vehicleMotion!;
    const state = motion.port as RapierPortState;
    for (const change of damage) {
      const damaged: SaveSnapshot = {
        ...saved,
        world: { ...saved.world, vehicleMotion: { ...motion, port: { ...state, ...change(state) } } },
      };
      let port: RapierPort | undefined;
      expect(() =>
        fixture({
          solver: true,
          restore: damaged,
          onPort: (made) => {
            port = made as RapierPort;
          },
        }),
      ).toThrow(expect.toSatisfy((error) => error instanceof SessionRestoreError && error.message.trim() !== ''));
      expect(port!.world()).toBeUndefined();
    }
  });

  it('turns solid with a tyre against a low kerb, before and after a save', async () => {
    const f = againstKerb();
    expect(f.moving()).toBe(false);
    const cells = carCells(f);
    // The car's nose is at the kerb, not short of it or past it.
    const nose = Math.max(...cells.map(([x]) => x));
    expect(nose).toBeGreaterThanOrEqual(kerbX - 1);
    expect(nose).toBeLessThanOrEqual(kerbX);

    const loaded = fixture({ solver: true, restore: await reload(f.snapshot()) });
    kerbAt(loaded.world, kerbX);
    loaded.run(STEP);

    expect(loaded.moving()).toBe(false);
    expect(carCells(loaded)).toEqual(cells);
  });

  it('drives on from a save with the weight it set off with, though fuel burned and a locker was emptied', async () => {
    const f = fixture({ blueprint: LOCKER_BUILD, solver: true });
    const [locker, pocket] = looseContainer(f.inventory, f.id)!;
    const load = heaviestFor(f.inventory, locker, pocket);
    expect(f.inventory.add(load, { kind: 'pocket', owner: locker, pocket })).toBe(true);
    const fuelled = () =>
      fuelTanksOf(registry, f.inventory.vehicles.get(f.id)!).reduce((sum, { item }) => {
        const contents = item.liquidContents;
        return sum + (contents?.kind === 'filled' ? contents.volumeMicrolitres : 0);
      }, 0);
    const filled = fuelled();
    f.seat();
    f.hold({ starter: true });
    f.run(2);
    f.hold({});
    f.session.drive.press('drive.gear.1');
    f.hold({ throttle: true });
    f.run(1);
    expect(fuelled()).toBeLessThan(filled);
    const laden = carModelOf(registry, f.inventory.vehicles.get(f.id)!).massKg;
    expect(f.inventory.move(load, { kind: 'hand', side: 'left' }).ok).toBe(true);
    expect(carModelOf(registry, f.inventory.vehicles.get(f.id)!).massKg).toBeLessThan(laden);
    expect(f.moving()).toBe(true);

    const loaded = fixture({ solver: true, restore: await reload(f.snapshot()) });
    const driven = [f, loaded].map((run) => {
      run.hold({ throttle: true, left: true });
      run.run(1);
      const { pose, velocity } = run.session.drive.view(run.id)!;
      return { pose, velocity };
    });

    expect(loaded.moving()).toBe(true);
    expect(driven[1]).toEqual(driven[0]);
  });

  it('is stopped by doors shut across its way in the session’s own world', () => {
    const f = fixture({ solver: true });
    // Facing west a door stands across the car's way, two blocks of it along the row.
    for (let z = ORIGIN[2] - 4; z <= ORIGIN[2] + 8; z += 2) {
      const door = f.inventory.entities.add({ type: 'wood_door', pos: [kerbX, 1, z], size: [1, 4, 2], facing: 'w' });
      expect(door).toBeDefined();
    }
    f.seat();
    f.hold({ starter: true });
    f.run(2);
    f.hold({});
    f.session.drive.press('drive.gear.1');
    f.hold({ throttle: true });
    f.run(1.5);
    f.hold({});
    f.run(8);
    expect(f.moving()).toBe(false);
    const nose = Math.max(...carCells(f).map(([x]) => x));
    expect(nose).toBeGreaterThanOrEqual(kerbX - 1);
    expect(nose).toBeLessThanOrEqual(kerbX);
  });

  it('starts again from where the solver parked it', () => {
    const f = againstKerb();
    const parked = standsAt(f);

    f.seat();
    f.hold({ brake: true });
    f.run(STEP * 2);

    expect(f.moving()).toBe(true);
    const position = standsAt(f);
    expect(Math.hypot(position.x - parked.x, position.y - parked.y, position.z - parked.z)).toBeLessThan(0.02);
  });

  describe('the driver’s own door, worked under way', () => {
    /** Simulated seconds by which a door has been worked and has swung to its stop. */
    const workedSeconds = 3;
    const openParts = (f: ReturnType<typeof fixture>): string[] =>
      f.inventory.vehicles
        .get(f.id)!
        .fittings.filter(({ open }) => open)
        .map(({ id }) => id);
    const door = (f: ReturnType<typeof fixture>) => f.session.seat.door(ownDoorway(f.session));
    /** At the wheel with the engine running in first gear, standing. */
    const atTheWheel = (onHandlingOutcomes?: (result: TickResult) => void) => {
      const f = fixture({ solver: true, ...(onHandlingOutcomes && { onHandlingOutcomes }) });
      f.seat();
      f.hold({ starter: true });
      f.run(2);
      f.hold({});
      f.session.drive.press('drive.gear.1');
      return f;
    };
    const pullAway = (f: ReturnType<typeof fixture>): void => {
      f.hold({ throttle: true });
      f.run(0.7);
      f.hold({});
    };
    const comeToRest = (f: ReturnType<typeof fixture>): void => {
      f.hold({ brake: true });
      f.run(3);
      f.hold({});
      f.run(8);
    };
    const cellKeys = (cells: readonly Vec3[]): Set<string> => new Set(cells.map((cell) => cell.join(',')));

    /** The cells the open door blocks that the shut car leaves free, asked of a car standing where it was placed. */
    const doorOnly = (): Vec3[] => {
      const f = atTheWheel();
      pullAway(f);
      comeToRest(f);
      const shut = cellKeys(carCells(f));
      door(f);
      f.run(workedSeconds);
      return carCells(f).filter((cell) => !shut.has(cell.join(',')));
    };
    /**
     * Works the door and waits out the handling, but not the swing: the car has taken the new shape once it is done.
     * Answers whether the press was taken and the car was still under way to take it.
     */
    const handled = (f: ReturnType<typeof fixture>): boolean => {
      const outcome = door(f);
      // Far longer than any door takes to handle, in simulated steps.
      for (let step = 0; step < 600 && f.session.queue.jobs.length > 0; step++) {
        f.run(STEP);
      }
      if (f.session.queue.jobs.length > 0) {
        throw new Error('The door was never handled');
      }
      return outcome === 'operating' && f.moving();
    };
    /** Road beyond the fixture's floor, enough to coast to rest on. */
    const extendRoad = (world: World): void => {
      const chunks = [2, 3].flatMap((cx) => [-1, 0, 1].map((cz) => [cx, cz] as const));
      for (const [cx, cz] of chunks) {
        const floor = new Chunk(cx, 0, cz);
        for (let at = 0; at < CHUNK * CHUNK; at++) {
          floor.set(at % CHUNK, 0, Math.floor(at / CHUNK), SOLID);
        }
        world.addChunk(floor);
        world.addChunk(new Chunk(cx, 1, cz));
      }
    };
    /** The cells a car standing where it was placed blocks: never yet moved it carries no pose to look around. */
    const placedCells = (f: ReturnType<typeof fixture>): Vec3[] => {
      const around = (axis: 0 | 2) => Array.from({ length: 21 }, (_, n) => ORIGIN[axis] - 10 + n);
      return around(0)
        .flatMap((x) => around(2).flatMap((z) => [1, 2, 3, 4, 5, 6, 7].map((y): Vec3 => [x, y, z])))
        .filter((cell) => f.session.physicalSolid(...cell));
    };
    const buildingDoor = [...registry.furniture.values()].find((def) => def.door && !def.door.hatch && !def.shape)!;
    const [wide, tall, deep] = buildingDoor.size;
    const footprint = ([x, y, z]: Vec3): string[] =>
      Array.from({ length: wide * tall * deep }, (_, n) =>
        [x + (n % wide), y + (Math.floor(n / wide) % tall), z + Math.floor(n / (wide * tall))].join(','),
      );
    /** Where a building door would take in cells of `opened` and none of `shut`. */
    const besideOnly = (opened: readonly Vec3[], shut: ReadonlySet<string>): Vec3 | undefined => {
      const openKeys = cellKeys(opened);
      return opened
        .flatMap(([x, , z]) =>
          Array.from({ length: wide * deep }, (_, n): Vec3 => [x - (n % wide), ORIGIN[1], z - Math.floor(n / wide)]),
        )
        .find((at) => {
          const cells = footprint(at);
          return cells.every((cell) => !shut.has(cell)) && cells.some((cell) => openKeys.has(cell));
        });
    };
    /**
     * Shuts a building door stood at `at`, beside a car under way where it was placed, its own door opened first or left
     * shut; answers whether the building door is still open, and why.
     */
    const shutBeside = (at: Vec3, opened: boolean) => {
      const failed: string[] = [];
      const f = atTheWheel((result) => failed.push(...result.failed.map(({ reason }) => reason)));
      const taken = !opened || handled(f);
      f.run(workedSeconds);
      const { type, size } = { type: buildingDoor.id, size: buildingDoor.size };
      const building = f.inventory.entities.add({ type, pos: at, size, facing: 'n' })!;
      f.inventory.entities.setOpen(building, true);
      f.session.queue.enqueueAction(DOOR_ACTION, 'fixture', 1, { entityUid: building.uid, closing: true });
      f.run(1.5);
      return { taken, open: building.open, failed };
    };

    it('opens and shuts while the car drives on, and stays as it was left once parked', () => {
      const f = atTheWheel();
      pullAway(f);
      expect(f.moving()).toBe(true);

      expect(door(f)).toBe('operating');
      f.run(workedSeconds);
      expect(f.moving(), 'open under way').toBe(true);
      const opened = openParts(f);
      expect(opened).not.toEqual([]);

      expect(door(f)).toBe('operating');
      f.run(workedSeconds);
      expect(f.moving(), 'shut under way').toBe(true);
      expect(openParts(f)).toEqual([]);

      expect(door(f)).toBe('operating');
      f.run(workedSeconds);
      comeToRest(f);
      expect(f.moving()).toBe(false);
      expect(openParts(f), 'parked open').toEqual(opened);
    });

    it('finishes under way a door begun at rest, from the seat but from nowhere else', () => {
      const failed: string[] = [];
      // Seated with the engine off the car stands, and the throttle held takes it under way.
      const seated = fixture({ solver: true });
      seated.seat();
      expect(door(seated)).toBe('operating');
      pullAway(seated);
      expect(seated.moving()).toBe(true);
      seated.run(workedSeconds);
      expect(openParts(seated)).not.toEqual([]);

      const generic = fixture({
        solver: true,
        onHandlingOutcomes: (result) => failed.push(...result.failed.map(({ reason }) => reason)),
      });
      generic.seat();
      const [closure] = generic.session.seat.doorway(ownDoorway(generic.session))!.closures;
      expect(generic.session.operateVehiclePart(generic.id, closure!)).toBeUndefined();
      pullAway(generic);
      expect(generic.moving()).toBe(true);
      generic.run(workedSeconds);
      expect(failed).toEqual([stillMoving]);
      expect(openParts(generic)).toEqual([]);
    });

    it('catches on what the shut car passes, until it is shut again', () => {
      const own = doorOnly();
      const abreast = new Set(
        (() => {
          const f = atTheWheel();
          pullAway(f);
          comeToRest(f);
          return carCells(f).map(([, , z]) => z);
        })(),
      );
      // A row beside the car that only the open door reaches, stood across the road ahead of it.
      const beside = own.find(([, , z]) => !abreast.has(z))!;
      expect(beside, 'the open door reaches past the shut car').toBeDefined();
      // Far enough on that the door can be shut again before the car gets there.
      const post = [Math.max(...own.map(([x]) => x)) + 36, beside[2]] as const;
      /** Drives two legs past the post, working the door `presses` times, once a leg, and answers where it stops. */
      const travelled = (presses: 0 | 1 | 2): number => {
        const f = atTheWheel();
        for (let y = 1; y < 4; y++) {
          f.world.setBlock(post[0], y, post[1], SOLID);
        }
        extendRoad(f.world);
        for (const leg of [0, 1]) {
          pullAway(f);
          if (leg < presses) {
            expect(handled(f)).toBe(true);
          }
          f.run(workedSeconds);
        }
        comeToRest(f);
        return standsAt(f).x;
      };
      const shut = travelled(0);

      expect(travelled(1), 'caught by the open door').toBeLessThan(shut - 0.5);
      expect(travelled(2), 'past it, shut again').toBeGreaterThan(shut - 0.5);
    });

    it('takes a door opened under way for the shape a building door shuts against', () => {
      // A car under way blocks no cells a test can read, so they are read off one standing where it was placed.
      const standing = fixture({ solver: true });
      standing.seat();
      const shut = cellKeys(placedCells(standing));
      expect(door(standing)).toBe('operating');
      standing.run(workedSeconds);
      const at = besideOnly(placedCells(standing), shut)!;
      expect(at, 'the open door reaches past the shut car').toBeDefined();

      expect(shutBeside(at, false), 'the shut car leaves it room').toEqual({ taken: true, open: false, failed: [] });
      expect(shutBeside(at, true)).toEqual({
        taken: true,
        open: true,
        failed: [registry.ui.get(fixtureIds.ui)!.doorCloseBlockedMessages.vehicle],
      });
    });
  });

  /** Starts the seated car from rest, drives it a short way and brakes it, then answers where it started from. */
  const driveAndStop = (f: ReturnType<typeof fixture>): number => {
    // Holding the starter on a running engine would stop it.
    if (!f.inventory.vehicles.driven(f.id)?.powertrain?.running) {
      f.hold({ starter: true });
      f.run(2);
    }
    f.hold({});
    f.session.drive.press('drive.gear.1');
    // A build never yet moved carries no pose, and stands at its placement.
    const from = f.carried()?.pose ? standsAt(f).x : ORIGIN[0] * blockSize;
    f.hold({ throttle: true });
    f.run(1.5);
    f.hold({ brake: true });
    f.run(5);
    f.hold({});
    f.run(8);
    return from;
  };

  sweepGroup('every build a driver can sit in', () => {
    it('starts again from where the solver parked it, and parks again', () => {
      let drivenTwice = 0;
      for (const blueprint of registry.vehicleBlueprints.keys()) {
        const f = fixture({ blueprint, solver: true });
        if (f.session.seat.sit(f.id) !== 'seated') {
          continue;
        }
        f.run(STEP * 2);
        for (const drive of ['first', 'second']) {
          const from = driveAndStop(f);
          expect(f.moving(), `${blueprint}, ${drive} drive`).toBe(false);
          expect(standsAt(f).x, `${blueprint}, ${drive} drive`).toBeGreaterThan(from + 1);
        }
        drivenTwice += 1;
      }
      expect(drivenTwice).toBeGreaterThan(0);
    });
  });
});
