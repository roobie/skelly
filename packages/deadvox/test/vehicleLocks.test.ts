// A lock a driver has engaged lasts as long as the parts that make it. These cases run on the classic 4×4, whose
// transfer case they make a lockable centre and whose rear axle they give a lock, whatever the shipped parts have.
import type { Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { LOCKS_HOLD_STEPS } from '@skelly/engine/internal/game/driverControls.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { carModelOf, Powertrain } from '@skelly/engine/vehicles';
import { contentLookup } from '@skelly/presentation/ui';
import { beforeAll, describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';
import { type DriveGame, driveGame, exportWindow, playBack } from './vehicleDriveReplaySupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

const base = baseRegistry();

/** `base` with `lockable` on the part `id`, its outputs no longer fixed together. */
const lockable = (
  items: Registry['items'],
  id: string,
  lock: { role: 'centre' | 'rear' | 'front'; initiallyLocked?: boolean },
) => {
  const item = items.get(id)!;
  const { coupled: _, ...part } = item.vehicle!;
  return new Map(items).set(id, { ...item, vehicle: { ...part, lockable: lock } });
};

const registry: Registry = {
  ...base,
  items: lockable(
    lockable(base.items, 'classic_4x4_transfer_case', { role: 'centre', initiallyLocked: true }),
    'classic_4x4_rear_axle',
    { role: 'rear' },
  ),
};

/**
 * `registry` with its front axle lockable too, and a band along the near side over both wheels there, which no shipped
 * build has. The rear drives the band.
 */
const banded = (): Registry => {
  const blueprint = registry.vehicleBlueprints.get('classic_4x4')!;
  const band = { id: 'near_band', part: 'cv9040_track_band', at: [0, 0, 0] } as const;
  return {
    ...registry,
    items: lockable(registry.items, 'classic_4x4_front_axle', { role: 'front' }),
    vehicleBlueprints: new Map(registry.vehicleBlueprints).set('classic_4x4', {
      ...blueprint,
      fittings: [
        ...blueprint.fittings,
        { ...band, at: [...band.at], supportedBy: ['rear_wheel_near', 'front_wheel_near'] },
      ],
    }),
  };
};

/** A parked classic 4×4, and what its driver and its mechanic do to it. */
const lockingCar = (content: Registry = registry) => {
  const inventory = new Inventory(content);
  const { vehicles } = inventory;
  const id = inventory.registerVehicle({
    blueprint: 'classic_4x4',
    placementKey: 'locks.car',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const vehicle = () => vehicles.get(id)!;
  const powertrain = () => {
    const car = carModelOf(content, vehicle());
    const still = car.wheels.map(() => 0);
    const built = new Powertrain(
      car.drive!,
      car.wheels.map(({ leg }) => leg),
      1 / 60,
      vehicles.driven(id)?.powertrain ?? { running: false },
    );
    return { built, still };
  };
  return {
    vehicles,
    id,
    vehicle,
    /** The stage the drive has in. */
    locked: () => powertrain().built.selected.locks,
    /** Presses for the next stage, standing still. */
    press: () => {
      const { built, still } = powertrain();
      built.changeLocks(still);
      vehicles.keepDriven(id, { handbrake: false, powertrain: built.state() });
    },
    takeOff: (fittingId: string) => {
      const before = vehicle();
      const taken = before.fittings.find((fitting) => fitting.id === fittingId)!;
      vehicles.replace(content, id, { ...before, fittings: before.fittings.filter((fitting) => fitting !== taken) });
      return () => vehicles.replace(content, id, before);
    },
    /** Another part of the same type in the place of the one fitted. */
    swap: (fittingId: string) => {
      const before = vehicle();
      vehicles.replace(content, id, {
        ...before,
        fittings: before.fittings.map((fitting) =>
          fitting.id === fittingId ? { ...fitting, item: inventory.create(fitting.item.type) } : fitting,
        ),
      });
    },
  };
};

describe('a driver’s locks and the parts they are made of', () => {
  it('keeps the stages whose parts are unchanged, and releases from the first that changed', () => {
    const car = lockingCar();
    car.press();
    expect(car.locked()).toBe('rear');

    car.takeOff('bonnet');
    expect(car.locked(), 'a part the drive does not go through').toBe('rear');
    car.swap('rear_axle');
    expect(car.locked(), 'another rear axle').toBe('centre');
    car.swap('transfer_case');
    expect(car.locked(), 'another transfer case').toBe('open');
  });

  it('releases a lock whose wheel is taken off, and does not engage it again when the wheel goes back', () => {
    const car = lockingCar();
    car.press();
    expect(car.locked()).toBe('rear');

    const refit = car.takeOff('rear_wheel_near');
    expect(car.locked()).toBe('centre');
    refit();
    expect(car.locked()).toBe('centre');
  });

  it('releases every lock once a shaft that feeds them is gone, and leaves new ones released', () => {
    const car = lockingCar();
    car.press();
    expect(car.locked()).toBe('rear');

    const refit = car.takeOff('prop_shaft');
    expect(car.locked()).toBe('open');
    refit();
    expect(car.locked()).toBe('open');
  });

  it('releases a lock the build came with when its part changes, though nobody has tried to start the car', () => {
    const car = lockingCar();
    car.swap('transfer_case');
    expect(car.locked()).toBe('open');
  });

  /** Restores what `car` saved, its choice of locks forged to `locks`. */
  const restoreForged = (car: ReturnType<typeof lockingCar>, content: Registry, locks: 'rear' | 'front') => {
    const saved = car.vehicles.snapshotState();
    const [{ id, vehicle }] = structuredClone(saved).instances as [(typeof saved.instances)[number]];
    const driven = vehicle.driven!;
    const changed = { ...vehicle, driven: { ...driven, powertrain: { ...driven.powertrain!, locks } } };
    new Inventory(content).vehicles.restoreState(content, { ...saved, instances: [{ id, vehicle: changed }] });
  };

  it('offers no lock on an axle that drives a band, to the drive as to the save', () => {
    const content = banded();
    const car = lockingCar(content);
    // From the centre it came with, the next press has no axle to add and releases.
    car.press();
    expect(car.locked()).toBe('open');
    for (const role of ['rear', 'front'] as const) {
      expect(() => restoreForged(car, content, role), role).toThrow('Invalid vehicle locks');
    }
  });

  it('refuses a saved choice of locks the build does not offer', () => {
    const car = lockingCar();
    car.press();

    expect(() => restoreForged(car, registry, 'rear')).not.toThrow();
    expect(() => restoreForged(car, registry, 'front')).toThrow('Invalid vehicle locks');
  });
});

/** The classic 4×4 of these cases in the game, its driver at the wheel unless a save already has them there. */
const atWheel = (options: Parameters<typeof driveGame>[0] = {}): DriveGame => {
  const game = driveGame({ blueprint: 'classic_4x4', content: registry, ...options });
  if (!options.restore) {
    if (game.session.seat.sit(game.id) !== 'seated') {
      throw new Error('The fixture could not seat the driver');
    }
    game.frames(2);
  }
  return game;
};

const stageIn = (game: DriveGame) => game.session.drive.view(game.id)!.reading!.locks;

const { coreMessages, diffLockSounds } = claimed(registry.ui, 'interface')!;
const cues = [diffLockSounds.release, ...diffLockSounds.engage];
const lockWords = Object.entries(coreMessages)
  .filter(([key]) => key.startsWith('diffLocks'))
  .map(([, words]) => words);

/** What the game has said and sounded of the locks. */
const told = (game: DriveGame) => ({
  words: game.notices.filter((notice) => typeof notice === 'string' && lockWords.includes(notice)),
  sounds: game.sounds.filter((sound) => cues.includes(sound)),
});

const reload = async (snapshot: Readonly<SaveSnapshot>): Promise<SaveSnapshot> =>
  (
    await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    })
  ).snapshot as SaveSnapshot;

const pendingIn = (snapshot: Readonly<SaveSnapshot>) => snapshot.character.player.driver?.pending;

describe('the locks key at a wheel', () => {
  it('engages once from a tap on a car no physics moves and nobody has tried to start, across a load', async () => {
    const game = atWheel({ noPhysics: true });
    expect(game.inventory.vehicles.driven(game.id)?.powertrain).toBeUndefined();
    game.tap('drive.locks');
    game.frame();
    const saved = game.capture();
    expect(pendingIn(saved)?.changeLocks, 'saved before the step that takes it').toBe(true);
    // Sitting down, the driver is told of the lock the car came with.
    expect(told(game)).toEqual({ words: [coreMessages.diffLocksCentre], sounds: [] });

    const loaded = atWheel({ noPhysics: true, restore: await reload(saved) });
    loaded.frames(3);

    // A second stage from the one press would have released them all.
    expect(stageIn(loaded)).toBe('rear');
    expect(told(loaded)).toEqual({ words: [coreMessages.diffLocksCentreRear], sounds: [diffLockSounds.engage[1]] });
  });

  it('answers a tap on a car with no engine with one refusal', () => {
    const onEngine = [
      'alternator',
      'starter_motor',
      'air_box',
      'fuel_pump',
      'drive_belt',
      'gearbox',
      'exhaust',
      'transfer_case',
      'prop_shaft',
      'front_prop_shaft',
    ];
    const game = atWheel({ noPhysics: true, absent: ['engine', ...onEngine] });
    game.tap('drive.locks');
    game.frames(3);

    expect(told(game)).toEqual({ words: [coreMessages.diffLocksIncomplete], sounds: [] });
  });

  it('keeps a release a hold has fired across a load, and drops a press half made', async () => {
    const game = atWheel({ noPhysics: true });
    game.press('drive.locks');
    game.frames(LOCKS_HOLD_STEPS / 2);
    const halfMade = await reload(game.capture());
    game.until(() => pendingIn(game.capture())?.releaseLocks === true, LOCKS_HOLD_STEPS);
    const fired = await reload(game.capture());

    const [early, late] = [halfMade, fired].map((restore) => {
      const loaded = atWheel({ noPhysics: true, restore });
      loaded.frames(LOCKS_HOLD_STEPS);
      return stageIn(loaded);
    });

    expect(early, 'no key is down after a load').toBe('centre');
    expect(late).toBe('open');
  });

  it('says and sounds nothing of a hold once no lock is left in', () => {
    const game = atWheel({ noPhysics: true });
    const hold = () => {
      game.press('drive.locks');
      game.frames(LOCKS_HOLD_STEPS + 2);
      game.release('drive.locks');
      game.frames(3);
    };
    hold();
    const released = {
      words: [coreMessages.diffLocksCentre, coreMessages.diffLocksOpen],
      sounds: [diffLockSounds.release],
    };
    expect(told(game)).toEqual(released);

    hold();

    expect(stageIn(game)).toBe('open');
    expect(told(game)).toEqual(released);
  });

  it('refuses a tap on the move, releases on a hold whose key coming up asks nothing, and replays so', async () => {
    const game = atWheel();
    game.startRecording();
    game.press('drive.starter');
    game.frames(120);
    game.release('drive.starter');
    game.tap('drive.gear.1');
    game.press('drive.throttle');
    const car = carModelOf(registry, game.inventory.vehicles.get(game.id)!);
    const engaging = () =>
      new Powertrain(
        car.drive!,
        car.wheels.map(({ leg }) => leg),
        1 / 60,
        game.inventory.vehicles.driven(game.id)!.powertrain!,
      ).changeLocks(game.port.wheelSpeeds());
    // Fast enough that the rear is refused.
    game.until(() => !engaging().ok, 240);
    game.frames(30);
    expect(engaging()).toEqual({ ok: false, refusal: 'tooFast' });

    game.tap('drive.locks');
    game.frames(3);
    expect(stageIn(game)).toBe('centre');
    const refused = { words: [coreMessages.diffLocksCentre, coreMessages.diffLocksTooFast], sounds: [] };
    expect(told(game)).toEqual(refused);

    game.press('drive.locks');
    game.frames(LOCKS_HOLD_STEPS + 2);
    expect(stageIn(game)).toBe('open');
    // Stopped, where a tap would engage.
    game.release('drive.throttle');
    game.press('drive.brake');
    game.until(() => {
      const { x, z } = game.session.drive.view(game.id)!.velocity;
      return Math.hypot(x, z) < 0.1;
    }, 1200);
    game.release('drive.locks');
    game.frames(3);
    expect(stageIn(game)).toBe('open');
    const released = [coreMessages.diffLocksTooFast, coreMessages.diffLocksOpen];
    expect(told(game)).toEqual({
      words: [coreMessages.diffLocksCentre, ...released],
      sounds: [diffLockSounds.release],
    });

    const replay = await exportWindow(game.recording.recorder!, game.capture());
    const { game: replayed } = await playBack(replay, 1 / 60, false, registry);
    expect(replayed.stepper.replayVerification).toBe('matched');
    expect(stageIn(replayed)).toBe('open');
    // The recording opens with the driver already at the wheel.
    expect(told(replayed)).toEqual({ words: released, sounds: [diffLockSounds.release] });
  });
});
