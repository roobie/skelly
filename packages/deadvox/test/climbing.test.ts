import { InputReplayRecorder } from '@skelly/engine/internal/game/inputReplay.ts';
import { InputReplayPlayer } from '@skelly/engine/internal/game/inputReplayPlayer.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, PHYSICS_RATE } from '@skelly/engine/session';
import { makeScale, type SolidAt, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import type { MoveIntent } from './playerFixture.ts';

const registry = baseRegistry();
const tuning = registry.player.get('player')!;

/** A platform of whole blocks ahead of the spawn, its near face at z = -1. */
const platform =
  (blocks: number): SolidAt =>
  (_x, y, z) =>
    y === 0 || (y >= 1 && y <= blocks && z < -1);

/** High enough above a step that pulling up costs stamina, low enough to be within reach. */
const HIGH = 3;

const makeRuntime = ({ isSolid = platform(HIGH), spawn = [0, 1, 0] as Vec3, yaw = 0 } = {}) => {
  let intent: MoveIntent = { ...IDLE };
  let pitch = 0;
  const refusals: string[] = [];
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world: new World(),
    isSolid,
    isOpaque: isSolid,
    scale: makeScale(0.5),
    seed: 73,
    start: 43_200,
    spawn,
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => intent,
      yaw: () => yaw,
      pitch: () => pitch,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    refusal: (text) => {
      refusals.push(text);
    },
    onRead: () => undefined,
  });
  const advance = (ticks = 1) => {
    for (let i = 0; i < ticks; i++) {
      session.frame(1 / PHYSICS_RATE);
      // The edges are one tick's; the held binding stays until the case changes it.
      intent = { ...intent, jumpPressed: false, jumpReleased: false, jumpCancelled: false };
    }
  };
  advance(2);
  const press = () => {
    intent = { ...intent, jump: true, jumpPressed: true };
  };
  const release = () => {
    intent = { ...intent, jump: false, jumpReleased: true };
  };
  return {
    session,
    refusals,
    advance,
    press,
    release,
    /** The intent the next tick reads. */
    intent: () => intent,
    drive: (next: MoveIntent) => {
      intent = next;
    },
    /** Down and up again between two ticks. */
    flick: () => {
      intent = { ...intent, jump: true, jumpPressed: true, jumpReleased: true };
    },
    lookDown: () => {
      pitch = -1.2;
    },
    /** Holds until the press has become a climb. */
    grip: (): boolean => {
      press();
      for (let tick = 0; tick < PHYSICS_RATE && !session.ledge.climbing; tick++) {
        advance();
      }
      return session.ledge.climbing;
    },
    finish: (): boolean => {
      for (let tick = 0; tick < 6 * PHYSICS_RATE && session.ledge.climbing; tick++) {
        advance();
      }
      return !session.ledge.climbing;
    },
    stamina: () => session.sim.body.exertion.amount,
  };
};

const holdTicks = Math.ceil(tuning.ledge.holdSimSeconds * PHYSICS_RATE);

describe('climbing a ledge', () => {
  it('jumps on a press in the open at once, and not again while the binding stays down', () => {
    const { session, press, advance } = makeRuntime({ isSolid: platform(0) });
    press();
    advance();
    expect(session.body.onGround).toBe(false);
    advance(PHYSICS_RATE);
    expect(session.body.onGround).toBe(true);
    advance(PHYSICS_RATE);
    expect(session.body.onGround).toBe(true);
  });

  it('jumps on release before the hold, and climbs nothing', () => {
    const { session, press, release, advance, stamina } = makeRuntime();
    const before = stamina();
    press();
    advance(holdTicks - 2);
    expect(session.body.onGround).toBe(true);
    release();
    advance();
    expect(session.body.onGround).toBe(false);
    expect(session.ledge.climbing).toBe(false);
    expect(stamina()).toBe(before);
  });

  it('climbs on a hold, pays once at the start and stands on top', () => {
    const { session, advance, grip, finish, stamina } = makeRuntime();
    const before = stamina();
    expect(grip()).toBe(true);
    const paid = stamina();
    expect(paid).toBeLessThan(before);
    expect(finish()).toBe(true);
    expect(stamina()).toBe(paid);
    expect(session.body.pos[1]).toBeCloseTo(1 + HIGH, 1);
    expect(session.body.pos[2]).toBeLessThan(-1);
    advance(PHYSICS_RATE / 2);
    expect(session.body.onGround).toBe(true);
  });

  it('lets go on release and falls without pushing off', () => {
    const { session, advance, release, grip } = makeRuntime();
    expect(grip()).toBe(true);
    advance(20);
    release();
    advance();
    expect(session.ledge.climbing).toBe(false);
    advance(PHYSICS_RATE);
    expect(session.body.pos[1]).toBeCloseTo(1, 1);
    expect(session.body.pos[2]).toBeGreaterThan(-1);
  });

  it('pushes off on a press that follows the release, even between the same two ticks', () => {
    const { session, advance, grip, flick, stamina } = makeRuntime();
    expect(grip()).toBe(true);
    advance(30);
    const before = stamina();
    flick();
    advance();
    expect(session.ledge.climbing).toBe(false);
    expect(session.body.vel[2]).toBeGreaterThan(0);
    expect(session.body.vel[1]).toBeGreaterThan(0);
    expect(stamina()).toBeLessThan(before);
  });

  it('replays a hold, then a release and press again between two ticks, to the same place', () => {
    const live = makeRuntime();
    const recorder = new InputReplayRecorder({} as Readonly<SaveSnapshot>);
    const run = (ticks: number) => {
      for (let tick = 0; tick < ticks; tick++) {
        recorder.recordTick({
          active: true,
          inputLocked: true,
          intent: live.intent(),
          yaw: 0,
          pitch: 0,
          walking: false,
          descending: false,
          worldReady: true,
        });
        live.advance();
      }
    };
    live.press();
    run(holdTicks + 30);
    expect(live.session.ledge.climbing).toBe(true);
    live.flick();
    run(PHYSICS_RATE);

    const replayed = makeRuntime();
    const player = new InputReplayPlayer(recorder.copyInputs(), () => undefined);
    for (let sample = player.next(); sample; sample = player.next()) {
      replayed.drive(sample.intent);
      replayed.advance();
    }
    expect(replayed.session.body.pos).toEqual(live.session.body.pos);
    expect(replayed.stamina()).toBe(live.stamina());
  });

  it('breaks its grip where the world changes across the way up, leaving the body outside it', () => {
    let lid = false;
    const open = platform(HIGH);
    const isSolid: SolidAt = (x, y, z) => open(x, y, z) || (lid && y === 6 && z >= -1 && z < 1);
    const { session, advance, grip } = makeRuntime({ isSolid });
    expect(grip()).toBe(true);
    lid = true;
    advance(3 * PHYSICS_RATE);
    expect(session.ledge.climbing).toBe(false);
    expect(session.body.pos[1]! + session.body.height).toBeLessThanOrEqual(6);
    expect(session.body.pos[2]).toBeGreaterThan(-1);
  });

  it('refuses a top with no room for even a crouch, and charges nothing', () => {
    const open = platform(HIGH);
    const roofed: SolidAt = (x, y, z) => open(x, y, z) || (y === HIGH + 2 && z < -1);
    const { session, refusals, press, advance, stamina } = makeRuntime({ isSolid: roofed });
    const before = stamina();
    press();
    advance(holdTicks + 2);
    expect(session.ledge.climbing).toBe(false);
    expect(refusals).toHaveLength(1);
    expect(stamina()).toBe(before);
  });

  it('holds at a drop without walking over it, then lowers itself for free', () => {
    const { session, advance, lookDown, grip, finish, stamina } = makeRuntime({
      spawn: [0, 1 + HIGH, -1.8],
      // The same platform, mirrored: the drop is ahead.
      isSolid: (_x, y, z) => y === 0 || (y >= 1 && y <= HIGH && z >= -3),
    });
    lookDown();
    advance(PHYSICS_RATE);
    const before = stamina();
    expect(grip()).toBe(true);
    expect(finish()).toBe(true);
    advance(PHYSICS_RATE);
    expect(session.body.pos[1]).toBeCloseTo(1, 1);
    expect(stamina()).toBe(before);
  });

  it('lowers itself over a rim that lies under what it stands on', () => {
    const { session, advance, lookDown, grip, finish } = makeRuntime({
      spawn: [0, 1 + HIGH, -1.9],
      // The outermost row of the platform is one block down, within a step.
      isSolid: (_x, y, z) => y === 0 || (y >= 1 && ((z >= -2 && y <= HIGH) || (z >= -3 && y < HIGH))),
    });
    lookDown();
    advance(PHYSICS_RATE);
    expect(session.body.pos[1]).toBeCloseTo(1 + HIGH, 1);
    expect(grip()).toBe(true);
    expect(finish()).toBe(true);
    advance(PHYSICS_RATE);
    expect(session.body.pos[1]).toBeCloseTo(1, 1);
  });
});
