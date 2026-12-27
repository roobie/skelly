/**
 * A recording that holds a drive ends in the recorded state when it is played back: the recorder, the replay driver,
 * the router that takes the keys and the game's own physics, together.
 */

import { actionText } from '@skelly/engine/input';
import { batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { batteriesOf, startMicrojoules } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { engineOf } from '@skelly/engine/internal/core/vehicleFuel.ts';
import { replayStateFingerprint } from '@skelly/engine/internal/game/inputReplay.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import { REVERSE_GEAR } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import type { RapierPortState } from '../src/vehicleMotion/rapierPort.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { type DriveGame, driveGame, exportWindow, ORIGIN, playBack, registry } from './vehicleDriveReplaySupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

/** Whether a part of the car is pushing against something that stands. */
const touching = ({ port }: DriveGame): boolean => {
  const world = port.world();
  if (!world) {
    return false;
  }
  return port.envelopes().some(({ collider }) =>
    port.obstacleHandles().some((obstacle) => {
      let pushed = false;
      world.contactPair(world.getCollider(collider), world.getCollider(obstacle), (manifold) => {
        for (let contact = 0; contact < manifold.numContacts(); contact++) {
          pushed ||= manifold.contactImpulse(contact) > 0;
        }
      });
      return pushed;
    }),
  );
};

const carView = (game: DriveGame) => game.session.drive.view(game.id)!;
const speed = (game: DriveGame): number => {
  const { x, z } = carView(game).velocity;
  return Math.hypot(x, z);
};
type Position = Readonly<{ x: number; z: number }>;
const distance = (from: Position, to: Position): number => Math.hypot(to.x - from.x, to.z - from.z);
const charges = (game: DriveGame): number[] =>
  batteriesOf(registry, game.inventory.vehicles.get(game.id)!).map(({ item }) => batteryEnergy(registry, item));
const controlsOf = (game: DriveGame) => game.capture().character.player.driver!.controls;
const startEngineAndPullAway = (game: DriveGame): void => {
  game.press('drive.starter');
  game.frames(120);
  game.release('drive.starter');
  game.tap('drive.gear.1');
  game.press('drive.throttle');
};

const openParts = (of: DriveGame): string[] =>
  of.inventory.vehicles
    .get(of.id)!
    .fittings.filter(({ open }) => open)
    .map(({ id }) => id);
const swinging = (game: DriveGame): boolean =>
  game.inventory.vehicles.swingClocks(game.id, game.session.sim.time).size > 0;
const pressOwnDoor = (game: DriveGame): void => {
  game.command({ kind: 'vehicle.doorway', ...ownDoorway(game.session), act: 'door' });
};
/** Frames enough to see the handling of a door through, and then its swing. */
const DOOR_FRAMES = 240;

/** Fails a drive that no longer gets where it says, rather than letting a test go on from somewhere else. */
const reached = (there: boolean, where: string): void => {
  if (!there) {
    throw new Error(`The drive did not reach: ${where}`);
  }
};

/** Drives off and presses the driver's door, leaving it in the middle of its handling. */
const pressedOnTheMove = (options?: Parameters<typeof driveGame>[0]): DriveGame => {
  const game = driveGame(options);
  game.startRecording();
  startEngineAndPullAway(game);
  game.frames(60);
  reached(speed(game) > 1, 'on the move');
  pressOwnDoor(game);
  // A press is taken at the next tick.
  game.frames(2);
  reached(game.session.queue.jobs.length === 1, 'the handling waiting');
  return game;
};

/** The same, run on until the handling is done and the door is swinging. */
const swingingOnTheMove = (options?: Parameters<typeof driveGame>[0]): DriveGame => {
  const game = pressedOnTheMove(options);
  game.until(() => game.session.queue.jobs.length === 0, DOOR_FRAMES);
  reached(swinging(game) && openParts(game).length > 0, 'the door swinging open');
  return game;
};

/** Brings the car to rest and lets it park. */
const park = (game: DriveGame): void => {
  game.release('drive.throttle');
  game.press('drive.brake');
  game.until(() => speed(game) < 0.1, 1200);
  // Out of gear and held by its lever, nothing asks the car to move and it comes to rest.
  game.tap('drive.gear-neutral');
  game.tap('drive.handbrake');
  game.release('drive.brake');
  game.until(() => game.inventory.vehicles.carried(game.id)?.moving === false, 1200);
};

/** Whether the open door has pushed on anything. */
const doorStruck = (game: DriveGame): boolean => {
  const world = game.port.world()!;
  const open = new Set(openParts(game));
  return game.port.envelopes().some(({ fittingId, collider }) => {
    if (!open.has(fittingId)) {
      return false;
    }
    const door = world.getCollider(collider);
    let pushed = false;
    world.contactPairsWith(door, (other) => {
      world.contactPair(door, other, (manifold) => {
        for (let contact = 0; contact < manifold.numContacts(); contact++) {
          pushed ||= manifold.contactImpulse(contact) > 0;
        }
      });
    });
    return pushed;
  });
};

/**
 * Saves `game` coasting, runs it and the game loaded from the save on for the same time, and gives the fingerprint of
 * each and of the save. A fingerprint takes in the solver's own bytes, so it holds the contacts and not only the car's
 * place.
 */
const goneOnBoth = async (game: DriveGame) => {
  game.release('drive.throttle');
  game.frame();
  const saved = game.capture();
  const loaded = driveGame({ restore: saved });
  reached(swinging(loaded) === swinging(game), 'the save with the swing as it was');
  game.frames(DOOR_FRAMES);
  loaded.frames(DOOR_FRAMES);
  const [atSave, unbroken, restored] = await Promise.all(
    [saved, game.capture(), loaded.capture()].map(replayStateFingerprint),
  );
  return { atSave, unbroken, restored };
};

describe('a door worked from a moving car, saved', () => {
  it('loads a save taken while the door is being handled with the door shut and nothing pending', () => {
    const game = pressedOnTheMove();
    const loaded = driveGame({ restore: game.capture() });
    game.frames(DOOR_FRAMES);
    loaded.frames(DOOR_FRAMES);

    expect(openParts(game), 'unbroken, the handling opens it').not.toEqual([]);
    expect(openParts(loaded)).toEqual([]);
    expect(loaded.session.queue.jobs).toHaveLength(0);
  });

  it('goes on from a save taken in the middle of the swing as it would have', async () => {
    const { atSave, unbroken, restored } = await goneOnBoth(swingingOnTheMove());

    expect(restored).toBe(unbroken);
    expect(unbroken, 'and it did go on').not.toBe(atSave);
  });

  it('goes on from a save taken after the open door struck a post as it would have', async () => {
    // A shut building door standing ahead where only the car's open door reaches.
    const furnish: NonNullable<Parameters<typeof driveGame>[0]>['furnish'] = (session) => {
      session.inventory.entities.add({
        type: 'wood_door',
        pos: [ORIGIN[0] + 28, 1, ORIGIN[2] + 3],
        size: [1, 4, 2],
        facing: 'w',
      });
    };
    const game = swingingOnTheMove({ furnish });
    game.until(() => doorStruck(game), 600);

    const { atSave, unbroken, restored } = await goneOnBoth(game);

    expect(restored).toBe(unbroken);
    expect(unbroken, 'and it did go on').not.toBe(atSave);
  });
});

describe('a recorded drive', () => {
  it('replays each window from its own start save, the second starting mid-drive and meeting a solid door', async () => {
    const game = driveGame({
      furnish: (session) => {
        // Doors shut in a row across the car's way.
        for (let z = ORIGIN[2] - 4; z <= ORIGIN[2] + 8; z += 2) {
          session.inventory.entities.add({
            type: 'wood_door',
            pos: [ORIGIN[0] + 22, 1, z],
            size: [1, 4, 2],
            facing: 'w',
          });
        }
      },
    });
    game.startRecording(240);
    const parked = carView(game).pose.position;
    let touched = false;
    let steered = false;
    let braked = false;
    const watch = (frames: number): void => {
      for (let frame = 0; frame < frames; frame++) {
        game.frame();
        touched ||= touching(game);
        steered ||= carView(game).input.steer !== 0;
        braked ||= carView(game).input.brake > 0;
      }
    };
    const steer = (key: string): void => {
      game.press(key);
      watch(8);
      game.release(key);
    };

    game.press('drive.starter');
    watch(120);
    game.release('drive.starter');
    game.tap('drive.gear.1');
    game.press('drive.throttle');
    watch(40);
    steer('drive.steer-left');
    steer('drive.steer-right');
    game.until(() => {
      touched ||= touching(game);
      return game.recording.previous !== undefined;
    }, 240);
    const first = game.recording.previous!;
    const second = game.recording.recorder!;
    const cutPose = carView(game).pose.position;
    // Not vacuous: moving at the cut, and no door met before it.
    expect(speed(game)).toBeGreaterThan(1);
    expect(distance(parked, cutPose)).toBeGreaterThan(1);
    expect(touched).toBe(false);
    expect(steered).toBe(true);
    steered = false;

    steer('drive.steer-right');
    steer('drive.steer-left');
    game.release('drive.throttle');
    steer('drive.brake');
    game.press('drive.throttle');
    watch(120);
    expect(game.recording.recorder).toBe(second);
    const end = game.capture();
    expect(distance(cutPose, carView(game).pose.position)).toBeGreaterThan(1);
    expect({ touched, steered, braked }).toEqual({ touched: true, steered: true, braked: true });

    // The fingerprint takes in the solver's own bytes, not only where the car stands.
    const motion = end.world.vehicleMotion!;
    const state = motion.port as RapierPortState;
    const middle = state.solver.length >> 1;
    const changed = state.solver[middle] === 'A' ? 'B' : 'A';
    const solver = `${state.solver.slice(0, middle)}${changed}${state.solver.slice(middle + 1)}`;
    const otherSolver: SaveSnapshot = {
      ...end,
      world: { ...end.world, vehicleMotion: { ...motion, port: { ...state, solver } } },
    };
    expect(await replayStateFingerprint(otherSolver)).not.toBe(await replayStateFingerprint(end));

    const windows = [await exportWindow(first, second.startSnapshot), await exportWindow(second, end)];
    const replays = await Promise.all(windows.map((window) => playBack(window)));
    expect(replays.map(({ game: replayed }) => replayed.stepper.replayVerification)).toEqual(['matched', 'matched']);

    // Frame rate changes how many frames a replay takes, and neither its ticks nor its end.
    const slow = await playBack(windows[1]!, 1 / 24);
    const fast = await playBack(windows[1]!, 1 / 144);
    expect(fast.framesTaken).toBeGreaterThan(slow.framesTaken);
    const ticks = windows[1]!.inputs.frames.length;
    expect(
      [slow, fast].map(({ game: replayed }) => [
        replayed.stepper.replayVerification,
        replayed.stepper.replayVerificationTick,
      ]),
    ).toEqual([
      ['matched', ticks],
      ['matched', ticks],
    ]);
  });

  it('puts a press no tick has recorded yet in the window whose end already holds it', async () => {
    const game = driveGame();
    game.startRecording(undefined, 3);
    const before = controlsOf(game).handbrake;
    const queueColumn = (cx: number, cz: number): void => {
      game.recording.recorder!.queueColumnChange({
        cx,
        cz,
        generated: true,
        simTimestamp: game.session.sim.time,
        simCompression: game.session.sim.compression.c,
      });
    };
    // Two columns fit the window; two more do not, and roll it over ahead of the next tick.
    queueColumn(40, 40);
    queueColumn(41, 40);
    game.frames(2);
    const first = game.recording.recorder!;
    queueColumn(42, 40);
    queueColumn(43, 40);
    game.tap('drive.handbrake');
    game.frame();
    const second = game.recording.recorder!;
    expect(second).not.toBe(first);
    expect(controlsOf(game).handbrake).toBe(!before);
    game.frames(5);

    // Exported with no tick after the presses, as from a game paused straight away.
    game.tap('drive.handbrake');
    game.tap('drive.gear-reverse');
    const end = game.capture();
    const windows = [await exportWindow(first, second.startSnapshot), await exportWindow(second, end)];
    const replays = await Promise.all(windows.map((window) => playBack(window)));

    expect(replays.map(({ game: replayed }) => replayed.stepper.replayVerification)).toEqual(['matched', 'matched']);
  });

  it('replays a drive that waited for ground not yet published', async () => {
    const game = driveGame({ heldAhead: true });
    game.startRecording();
    const recorder = game.recording.recorder!;
    startEngineAndPullAway(game);
    let last = -1;
    game.until(() => {
      const { time } = game.session.sim;
      const stalled = time === last;
      last = time;
      return stalled;
    }, 900);
    // Not vacuous: it was on the move, and nothing is ticked while it waits.
    expect(speed(game)).toBeGreaterThan(1);
    const waitingAt = carView(game).pose.position;
    const ticks = recorder.tickCount;
    game.frames(30);
    expect(recorder.tickCount).toBe(ticks);
    game.publishHeld();
    game.frames(120);
    expect(distance(waitingAt, carView(game).pose.position)).toBeGreaterThan(1);

    const replay = await exportWindow(recorder, game.capture());
    const { game: replayed } = await playBack(replay, 1 / 60, true);

    expect(replayed.stepper.replayVerification).toBe('matched');
    expect(replayed.stepper.replayVerificationTick).toBe(recorder.tickCount);
  });

  it('replays presses on a doorway of a moving car: the tap works its door, and nobody gets out', async () => {
    const game = driveGame();
    game.startRecording();
    const full = charges(game)[0]!;
    // The payment is read on the step that catches, before the running engine gives any of it back.
    game.press('drive.starter');
    game.until(() => game.inventory.vehicles.driven(game.id)?.powertrain?.running === true, 600);
    const engine = engineOf(registry, game.inventory.vehicles.get(game.id)!)!;
    expect(full - charges(game)[0]!, 'the start was paid for').toBe(startMicrojoules(engine));
    game.release('drive.starter');
    game.tap('drive.gear.1');
    game.press('drive.throttle');
    game.frames(60);
    expect(speed(game), 'on the move').toBeGreaterThan(1);
    const doorway = { kind: 'vehicle.doorway', ...ownDoorway(game.session) } as const;
    const seat = game.session.seat.occupied;
    game.command({ ...doorway, act: 'door' });
    game.command({ ...doorway, act: 'leave' });
    // Coasting from here keeps the drive on the fixture's ground.
    game.release('drive.throttle');
    game.frames(120);
    expect(speed(game), 'still on the move').toBeGreaterThan(1);
    const { stillMoving } = actionText(registry).vehicleParts;
    expect(game.refusals, 'only the way out was refused').toEqual([stillMoving]);
    expect(game.session.seat.occupied, 'still seated').toEqual(seat);
    expect(openParts(game), 'the door opened').not.toEqual([]);
    game.command({ ...doorway, act: 'door' });
    game.frames(DOOR_FRAMES);
    expect(speed(game), 'on the move as it shut').toBeGreaterThan(1);
    expect(openParts(game), 'and shut again').toEqual([]);
    park(game);

    const recorder = game.recording.recorder!;
    const window = await exportWindow(recorder, game.capture());
    const { game: replayed } = await playBack(window);

    expect(replayed.stepper.replayVerification).toBe('matched');
    expect(replayed.refusals, 'the replay judges both alike').toEqual(game.refusals);
    expect(openParts(replayed)).toEqual(openParts(game));
    expect(replayed.session.seat.occupied).toEqual(seat);
    expect(charges(replayed), 'and the replay pays and charges alike').toEqual(charges(game));
    expect(actionsOf(game, 'vehicle.doorway'), 'every press is in the recording').toHaveLength(3);
  });

  it('replays a window that begins in the middle of a swing on the move', async () => {
    const game = swingingOnTheMove();
    game.startRecording();
    const recorder = game.recording.recorder!;
    expect(swinging(game), 'the window starts mid-swing').toBe(true);
    game.release('drive.throttle');
    game.frames(DOOR_FRAMES);
    park(game);

    const window = await exportWindow(recorder, game.capture());
    const { game: replayed } = await playBack(window);

    expect(replayed.stepper.replayVerification).toBe('matched');
    expect(openParts(replayed)).toEqual(openParts(game));
  });

  /** Records `gesture` at a parked car and plays it back. */
  const replayOf = async (gesture: (game: DriveGame) => void) => {
    const game = driveGame();
    game.startRecording();
    gesture(game);
    const recorder = game.recording.recorder!;
    const window = await exportWindow(recorder, game.capture());
    const { game: replayed } = await playBack(window);
    return { game, verification: replayed.stepper.replayVerification };
  };

  const actionsOf = (game: DriveGame, name: string) =>
    game.recording
      .recorder!.copyInputs()
      .actions.filter(({ action }) => action === name)
      .map(({ phase, tick }) => ({ phase, tick }));

  it('replays two throttle presses made between the same two samples as full throttle', async () => {
    const { game, verification } = await replayOf((live) => {
      live.tap('drive.throttle-down');
      live.frames(1);
      live.tap('drive.throttle');
      live.press('drive.throttle');
      live.frames(60);
    });

    expect(verification).toBe('matched');
    expect(controlsOf(game).pedal.percent).toBeLessThan(100);
    expect(carView(game).input.throttle).toBe(1);
    const downs = actionsOf(game, 'drive.throttle').filter(({ phase }) => phase === 'down');
    expect(downs.map(({ tick }) => tick)).toEqual([downs[0]!.tick, downs[0]!.tick]);
  });

  it('replays a throttle raise cancelled before its release as no step of the setting', async () => {
    let before = 0;
    const { game, verification } = await replayOf((live) => {
      live.tap('drive.throttle-down');
      live.frames(1);
      before = controlsOf(live).pedal.percent;
      // A chord takes the key: the gate sends no release for it.
      live.press('drive.throttle-up');
      live.frames(20);
    });

    expect(verification).toBe('matched');
    // Below its ceiling, so a raise would have shown.
    expect(before).toBeLessThan(100);
    expect(controlsOf(game).pedal.percent).toBe(before);
    expect(actionsOf(game, 'drive.throttle-up').map(({ phase }) => phase)).toEqual(['down']);
  });

  it('replays a handbrake press that a wait begun on the last tick refused as no change', async () => {
    let before: boolean | undefined;
    const { game, verification } = await replayOf((live) => {
      live.frames(1);
      before = controlsOf(live).handbrake;
      expect(live.command({ kind: 'action.wait' })).toBeUndefined();
      live.frames(1);
      // Not vacuous: the wait is what refuses the press.
      expect(live.session.sim.compression.refusesKeys).toBe(true);
      live.tap('drive.handbrake');
    });

    expect(verification).toBe('matched');
    expect(controlsOf(game).handbrake).toBe(before);
  });

  it('replays a gear change made on a car at rest', async () => {
    let parked: Position | undefined;
    const { game, verification } = await replayOf((live) => {
      parked = carView(live).pose.position;
      live.tap('drive.gear-reverse');
      live.frames(20);
    });

    expect(verification).toBe('matched');
    expect(game.inventory.vehicles.driven(game.id)?.powertrain?.gear).toBe(REVERSE_GEAR);
    expect(distance(parked!, carView(game).pose.position)).toBeLessThan(0.05);
  });
});
