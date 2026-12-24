/**
 * A recording that holds a drive ends in the recorded state when it is played back: the recorder, the replay driver,
 * the router that takes the keys and the game's own physics, together.
 */

import { replayStateFingerprint } from '@skelly/engine/internal/game/inputReplay.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import { REVERSE_GEAR } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import type { RapierPortState } from '../src/vehicleMotion/rapierPort.ts';
import { type DriveGame, driveGame, exportWindow, ORIGIN, playBack } from './vehicleDriveReplaySupport.ts';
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

const travelled = (from: Readonly<SaveSnapshot>, to: Readonly<SaveSnapshot>): number => {
  const [a, b] = [from, to].map((snapshot) => snapshot.world.vehicleMotion?.pose.position ?? { x: 0, y: 0, z: 0 });
  return Math.hypot(b!.x - a!.x, b!.z - a!.z);
};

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
    game.press('drive.starter');
    game.frames(120);
    game.release('drive.starter');
    game.tap('drive.gear.1');
    game.press('drive.throttle');
    let touchedInFirst = false;
    while (!game.recording.previous) {
      game.frame();
      touchedInFirst ||= touching(game);
    }
    const first = game.recording.previous;
    const second = game.recording.recorder!;
    let touchedInSecond = false;
    while (second.tickCount < 200 && game.recording.recorder === second) {
      game.frame();
      touchedInSecond ||= touching(game);
    }
    expect(game.recording.recorder).toBe(second);
    const end = game.capture();

    // Not vacuous: the car was moving at the cut, moved in both windows and met the door in the second alone.
    const cut = second.startSnapshot;
    expect(cut.world.vehicleMotion).toBeDefined();
    expect(end.world.vehicleMotion).toBeDefined();
    expect(travelled(first.startSnapshot, cut)).toBeGreaterThan(1);
    expect(travelled(cut, end)).toBeGreaterThan(1);
    expect(touchedInFirst).toBe(false);
    expect(touchedInSecond).toBe(true);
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

    const windows = [await exportWindow(first, cut), await exportWindow(second, end)];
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
    for (const { game: replayed } of [...replays, slow, fast]) {
      replayed.port.release();
    }
    game.port.release();
  });

  /** Records `gesture` at a parked car and plays it back. */
  const replayOf = async (gesture: (game: DriveGame) => void) => {
    const game = driveGame();
    game.startRecording();
    gesture(game);
    const recorder = game.recording.recorder!;
    const window = await exportWindow(recorder, game.capture());
    const { game: replayed } = await playBack(window);
    replayed.port.release();
    return { game, verification: replayed.stepper.replayVerification };
  };

  const pedalSetting = (game: DriveGame): number => game.capture().character.player.driver!.controls.pedal.percent;

  it('replays two throttle presses made between the same two samples as full throttle', async () => {
    const { game, verification } = await replayOf((live) => {
      live.tap('drive.throttle-down');
      live.frames(1);
      live.tap('drive.throttle');
      live.press('drive.throttle');
      live.frames(60);
    });

    expect(verification).toBe('matched');
    expect(pedalSetting(game)).toBeLessThan(100);
    expect(game.session.drive.view(game.id)!.input.throttle).toBe(1);
    const downs = game.recording
      .recorder!.copyInputs()
      .actions.filter(({ action, phase }) => action === 'drive.throttle' && phase === 'down');
    expect(downs.map(({ tick }) => tick)).toEqual([downs[0]!.tick, downs[0]!.tick]);
    game.port.release();
  });

  it('replays a throttle raise cancelled before its release as no step of the setting', async () => {
    let before = 0;
    const { game, verification } = await replayOf((live) => {
      live.tap('drive.throttle-down');
      live.frames(1);
      before = pedalSetting(live);
      // A chord takes the key: the gate sends no release for it.
      live.press('drive.throttle-up');
      live.frames(20);
    });

    expect(verification).toBe('matched');
    expect(pedalSetting(game)).toBe(before);
    game.port.release();
  });

  it('replays a gear change made on a car at rest', async () => {
    let parked: ReturnType<DriveGame['session']['drive']['view']>;
    const { game, verification } = await replayOf((live) => {
      parked = live.session.drive.view(live.id);
      live.tap('drive.gear-reverse');
      live.frames(20);
    });

    expect(verification).toBe('matched');
    expect(game.inventory.vehicles.driven(game.id)?.powertrain?.gear).toBe(REVERSE_GEAR);
    const { position } = game.session.drive.view(game.id)!.pose;
    const from = parked!.pose.position;
    expect(Math.hypot(position.x - from.x, position.z - from.z)).toBeLessThan(0.05);
    game.port.release();
  });
});
