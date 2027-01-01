import { actionText } from '@skelly/engine/input';
import { boxSource, type ConvexPiece, convexPiece, transformSource } from '@skelly/engine/internal/core/convexQuery.ts';
import { landingHeight } from '@skelly/engine/internal/core/ledge.ts';
import type { Body } from '@skelly/engine/internal/core/physics.ts';
import { DEFAULT_REPLAY_START_STATE, InputReplayRecorder } from '@skelly/engine/internal/game/inputReplay.ts';
import { InputReplayPlayer } from '@skelly/engine/internal/game/inputReplayPlayer.ts';
import { type JumpGesture, LedgeInput } from '@skelly/engine/internal/game/ledgeInput.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import {
  createSession,
  createSimulationStepper,
  IDLE,
  type InputRecording,
  PHYSICS_RATE,
  recordStreamedColumnChange,
  type SessionControls,
} from '@skelly/engine/session';
import { offSide, realSeconds as realDuration } from '@skelly/engine/sim';
import { makeScale, type SolidAt, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import type { MoveIntent } from './playerFixture.ts';
import { solidsOver } from './vehicleHullSupport.ts';

const registry = baseRegistry();
const tuning = registry.player.get('player')!;

/** A platform of whole blocks ahead of the spawn, its near face at z = -1. */
const platform =
  (blocks: number): SolidAt =>
  (_x, y, z) =>
    y === 0 || (y >= 1 && y <= blocks && z < -1);

/** High enough above a step that pulling up costs stamina, low enough to be within reach. */
const HIGH = 3;

const makeRuntime = ({
  isSolid = platform(HIGH),
  spawn = [0, 1, 0] as Vec3,
  yaw = 0,
  sample = undefined as SessionControls['sampleAtPlayerTick'],
  content = registry,
} = {}) => {
  let intent: MoveIntent = { ...IDLE };
  let pitch = 0;
  let heading = yaw;
  let freeLooking = false;
  const refusals: string[] = [];
  const played: string[] = [];
  let gripsTaken = 0;
  const world = new World();
  const session = createSession({
    registry: content,
    actorFigureFiles: stackActorFigureFiles(content),
    world,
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
      yaw: () => heading,
      pitch: () => pitch,
      walking: () => false,
      descending: () => false,
      freeLooking: () => freeLooking,
      gripTaken: () => {
        gripsTaken += 1;
      },
      ...(sample ? { sampleAtPlayerTick: sample } : {}),
    },
    audio: { play: (sound) => played.push(sound.event) },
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
    world,
    turnAside: () => {
      heading += Math.PI / 2;
    },
    lookFreely: () => {
      freeLooking = true;
    },
    refusals,
    played,
    gripsTaken: () => gripsTaken,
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

/** A live runtime that records each tick's sample as the session took it. */
const makeRecorded = (columnChangeEventLimit?: number) => {
  const recording: InputRecording = {
    recorder: new InputReplayRecorder(
      {} as Readonly<SaveSnapshot>,
      undefined,
      [],
      columnChangeEventLimit === undefined ? {} : { columnChangeEventLimit },
    ),
    previous: undefined,
    stoppedReason: undefined,
  };
  const runtime = makeRuntime({
    sample: (_tick, live, time, compression) => {
      recording.recorder!.recordTick(live, compression, time);
      return live;
    },
  });
  return { ...runtime, recording };
};

/** Plays a recording's samples back through the player's input boundary. */
const replay = ({ recorder }: InputRecording) => {
  const player = new InputReplayPlayer(recorder!.copyInputs(), () => undefined);
  const runtime = makeRuntime({ sample: () => player.next()! });
  while (!player.finished) {
    runtime.advance();
  }
  return runtime;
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

  it('pays for the climb alone on the tick it starts, with no sprint or recovery beside it', () => {
    const paid = (sprinting: boolean): number => {
      const { session, advance, drive, intent, stamina } = makeRuntime({ spawn: [0, 1, 30] });
      drive({ ...intent(), forward: 1, sprint: true });
      advance(10 * PHYSICS_RATE);
      drive({ ...intent(), sprint: sprinting, jump: true, jumpPressed: true });
      let before = stamina();
      for (let tick = 0; tick < PHYSICS_RATE && !session.ledge.climbing; tick++) {
        before = stamina();
        advance();
      }
      expect(session.ledge.climbing).toBe(true);
      return before - stamina();
    };
    const plain = makeRuntime();
    const rested = plain.stamina();
    plain.grip();
    const cost = rested - plain.stamina();
    expect(paid(true)).toBeCloseTo(cost, 6);
    expect(paid(false)).toBeCloseTo(cost, 6);
  });

  it('starts no climb while a swing is still in the air', () => {
    const { session, refusals, press, advance, stamina } = makeRuntime();
    const before = stamina();
    press();
    advance(holdTicks - 2);
    session.playerCombat.beginMeleeSwing({
      origin: session.chest(),
      direction: [0, 0, -1],
      weapon: FISTS_MELEE,
      profile: 'fists',
      twoHanded: false,
      hands: { right: null, left: null },
    });
    advance(3);
    expect(session.ledge.climbing).toBe(false);
    expect(refusals).toHaveLength(1);
    expect(stamina()).toBe(before);
  });

  it('tells the input owner to end held gestures once, when the grip is taken', () => {
    const { gripsTaken, grip, finish } = makeRuntime();
    expect(grip()).toBe(true);
    expect(finish()).toBe(true);
    expect(gripsTaken()).toBe(1);
  });

  it('treads on what lies where a climb sets the player down', () => {
    const { session, played, grip, finish } = makeRuntime();
    for (const x of [-1, 0]) {
      for (const z of [-3, -2]) {
        session.inventory.add(session.inventory.create('glass_shards'), { kind: 'pile', pos: [x, 1 + HIGH, z] });
      }
    }
    expect(grip()).toBe(true);
    expect(finish()).toBe(true);
    expect(played.filter((event) => event === 'glass_crunch')).toHaveLength(1);
  });

  it('drops the press when the player turns away while it waits, without jumping', () => {
    const { session, advance, press, turnAside, stamina } = makeRuntime();
    const before = stamina();
    press();
    advance(3);
    turnAside();
    advance(holdTicks + 2);
    expect(session.ledge.climbing).toBe(false);
    expect(session.body.pos[1]).toBeCloseTo(1, 2);
    expect(stamina()).toBe(before);
  });

  it('gives no push off to a press that comes too late', () => {
    const { session, advance, grip, release, press, stamina } = makeRuntime();
    expect(grip()).toBe(true);
    advance(30);
    release();
    advance(Math.ceil(tuning.ledge.pushOff.windowSimSeconds * PHYSICS_RATE) + 1);
    const before = stamina();
    press();
    advance();
    expect(session.body.vel[2]).toBeCloseTo(0, 6);
    expect(stamina()).toBeGreaterThanOrEqual(before);
  });

  it('brings a player who had to crouch to their knees on a low top', () => {
    const open = platform(HIGH);
    const { session, grip, finish, advance } = makeRuntime({
      isSolid: (x, y, z) => open(x, y, z) || (y === HIGH + 4 && z < -1),
    });
    expect(grip()).toBe(true);
    expect(finish()).toBe(true);
    advance(PHYSICS_RATE);
    expect(session.stance).toBe('crouching');
    expect(session.body.pos[1]).toBeCloseTo(1 + HIGH, 1);
  });

  it('leaves the body clear of everything when let go while still getting down to crouch', () => {
    const open = platform(HIGH);
    const roofed: SolidAt = (x, y, z) => open(x, y, z) || (y === HIGH + 4 && z < -1);
    const { session, grip, release, advance } = makeRuntime({ isSolid: roofed });
    expect(grip()).toBe(true);
    advance(2);
    release();
    advance(2 * PHYSICS_RATE);
    expect(session.ledge.climbing).toBe(false);
    expect(session.body.pos[1]).toBeCloseTo(1, 1);
    expect(session.body.pos[2]).toBeGreaterThan(-1);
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
    const live = makeRecorded();
    live.press();
    live.advance(holdTicks + 30);
    expect(live.session.ledge.climbing).toBe(true);
    live.flick();
    live.advance(PHYSICS_RATE);

    const replayed = replay(live.recording);
    expect(replayed.session.body.pos).toEqual(live.session.body.pos);
    expect(replayed.stamina()).toBe(live.stamina());
  });

  it('exports no climb that a full column log cut off part way', () => {
    const live = makeRecorded(2);
    const stepper = createSimulationStepper({
      sim: live.session.sim,
      advance: (simDt, until) => live.session.frame(simDt, until),
      worldReady: () => true,
      gameFrozen: () => false,
      replayPlayer: undefined,
      replayDriver: undefined,
      replay: undefined,
      recording: live.recording,
      climb: live.session.ledge,
      captureSnapshot: () => ({}) as Readonly<SaveSnapshot>,
      generatedColumns: () => [],
      captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
    });
    expect(live.grip()).toBe(true);
    live.advance(30);
    // Two changes fill the window's log and a third overflows it, which rolls the window at the next step.
    for (const cx of [9, 10, 11]) {
      live.advance();
      recordStreamedColumnChange(live.recording, {
        cx,
        cz: 9,
        generated: true,
        simTimestamp: live.session.sim.time,
        simCompression: 1,
      });
    }
    stepper.step(realDuration(1 / PHYSICS_RATE), { menuPaused: false });
    expect(live.session.ledge.climbing).toBe(false);
    // An export starts at the earlier window when there is one, and its frames would climb on past this tick.
    expect(live.recording.previous).toBeUndefined();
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
    const { session, advance, lookDown, press, drive, intent, finish, stamina } = makeRuntime({
      spawn: [0, 1 + HIGH, -2.6],
      // The same platform, mirrored: the drop is ahead.
      isSolid: (_x, y, z) => y === 0 || (y >= 1 && y <= HIGH && z >= -3),
    });
    lookDown();
    advance(PHYSICS_RATE);
    const before = stamina();
    const at = session.body.pos[2]!;
    drive({ ...intent(), forward: 1 });
    press();
    advance(holdTicks + 1);
    expect(session.ledge.climbing).toBe(true);
    expect(session.body.pos[2]).toBeCloseTo(at, 1);
    expect(finish()).toBe(true);
    drive({ ...intent(), forward: 0 });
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

  it('refuses a way down with no room in words about landing', () => {
    const { session, advance, lookDown, press, refusals } = makeRuntime({
      spawn: [0, 1 + HIGH, -2.4],
      // The drop is ahead, under something that hangs too low to get out over it.
      isSolid: (_x, y, z) => y === 0 || (y >= 1 && y <= HIGH && z >= -3) || (y === HIGH + 3 && z < -3),
    });
    lookDown();
    advance(PHYSICS_RATE);
    press();
    advance(holdTicks + 2);
    expect(session.ledge.climbing).toBe(false);
    expect(refusals).toEqual([actionText(registry).climb.refused.noLanding]);
  });

  it('lets go when somebody steps into the way', () => {
    const { session, grip, finish } = makeRuntime();
    expect(grip()).toBe(true);
    session.actors.add(registry.actors.get('shambler')!, [0, 1 + HIGH, -2], [0, 0, 1]);
    expect(finish()).toBe(true);
    // Its middle never got past the face.
    expect(session.body.pos[2]).toBeGreaterThan(-1);
  });

  it('meets the shape somebody in the way has, not only their box', () => {
    const { session, grip, finish } = makeRuntime();
    expect(grip()).toBe(true);
    // Far to one side by the box, and reaching right across by the shape.
    session.actors.add(registry.actors.get('shambler')!, [8, 1, 0], [0, 0, 1]);
    const [, actor] = [...session.actors.store.entries()][0]!;
    const reaching = { overlapsTerrain: () => false, overlapsTerrainBelow: () => false, overlapsBox: () => true };
    Object.assign(session.actors, {
      shapeOf: (body: Body) => (body === actor.body ? reaching : undefined),
    });
    expect(finish()).toBe(true);
    expect(session.body.pos[2]).toBeGreaterThan(-1);
  });

  it('offers no climb while the look is free of the body', () => {
    const { session, advance, lookFreely } = makeRuntime();
    expect(session.climbHint()).toBeDefined();
    lookFreely();
    advance();
    expect(session.climbHint()).toBeUndefined();
  });

  it('asks for a free hand once one is full, but not while the hands are at a job', () => {
    const { session, advance } = makeRuntime();
    const shards = session.inventory.create('glass_shards');
    session.inventory.add(shards, { kind: 'pile', pos: [0, 1, 0] });
    expect(session.queue.enqueue(shards, { kind: 'hand', side: offSide(session.character) }).ok).toBe(true);
    expect(session.queue.busy).toBe(true);
    expect(session.climbHint()).toBeUndefined();
    session.sim.scheduler.advance(session.queue.remaining + 0.5);
    advance();
    expect(session.queue.busy).toBe(false);
    expect(session.climbHint()).toBe(actionText(registry).climb.refused.noHand);
  });

  it('withdraws what it offered once the surroundings change', () => {
    let roofed = false;
    const open = platform(HIGH);
    const { session, world } = makeRuntime({
      isSolid: (x, y, z) => open(x, y, z) || (roofed && y === HIGH + 2 && z < -1),
    });
    const offered = session.climbHint();
    roofed = true;
    world.setBlock(40, 1, 40, 1);
    expect(offered).toBeDefined();
    expect(session.climbHint()).not.toBe(offered);
  });
});

describe('athletics', () => {
  /** A runtime whose athletics provider goes by another id, at a level reached by practising it. */
  const atLevel = (level: number) => {
    const content = baseRegistry();
    const { id: _, ...skill } = content.skills.get('athletics')!;
    content.skills.delete('athletics');
    content.skills.set('fixture_scrambling', { ...skill, id: 'fixture_scrambling' });
    const runtime = makeRuntime({ content });
    while (runtime.session.character.skills.fixture_scrambling! < level) {
      runtime.session.character.awardPractice('fixture_scrambling', 1, level);
    }
    return runtime;
  };
  /** Climbs, and returns what it took from the stamina and how many ticks it moved for. */
  const climbed = ({ session, grip, advance, stamina }: ReturnType<typeof makeRuntime>) => {
    const before = stamina();
    grip();
    let ticks = 0;
    for (; session.ledge.climbing && ticks < 6 * PHYSICS_RATE; ticks++) {
      advance();
    }
    return { cost: before - stamina(), ticks, height: session.body.pos[1] };
  };

  it('makes the same climb quicker and cheaper for whoever has practised it', () => {
    const novice = climbed(atLevel(0));
    const trained = climbed(atLevel(5));
    expect(novice.ticks).toBeGreaterThan(0);
    expect(trained.cost).toBeLessThan(novice.cost);
    expect(trained.ticks).toBeLessThan(novice.ticks);
    expect(trained.height).toBe(novice.height);
  });

  const practised = ({ session }: ReturnType<typeof makeRuntime>) => {
    const { practice, climbed: places } = session.character.snapshotState();
    return { practice, places };
  };

  it('gives practice for a climb that arrives', () => {
    const runtime = makeRuntime();
    const before = practised(runtime);
    expect(runtime.grip()).toBe(true);
    expect(runtime.finish()).toBe(true);
    expect(practised(runtime)).not.toEqual(before);
  });

  it('gives none for a climb let go of part way, or then pushed off', () => {
    const runtime = makeRuntime();
    const { session, advance, stamina } = runtime;
    const before = practised(runtime);
    expect(runtime.grip()).toBe(true);
    advance(30);
    runtime.release();
    advance();
    expect(session.ledge.climbing).toBe(false);
    expect(practised(runtime)).toEqual(before);
    const [held, height] = [stamina(), session.body.pos[2]];
    runtime.press();
    advance(5);
    // The push off was paid for and carried the body out from the face.
    expect(stamina()).toBeLessThan(held);
    expect(session.body.pos[2]).toBeGreaterThan(height);
    advance(PHYSICS_RATE);
    expect(practised(runtime)).toEqual(before);
  });

  it('takes no stamina and teaches nothing for a rise of exactly the free height, at any elevation', () => {
    const free = tuning.ledge.effort.freeRise / BLOCK_METRES;
    // Two resting heights this far up subtract to a hair more than the two blocks between their floors.
    const floorTop = 30;
    const runtime = makeRuntime({
      isSolid: (_x, y, z) => y === floorTop - 1 || (y >= floorTop && y < floorTop + free && z < -1),
      spawn: [0, floorTop, 0],
    });
    const { session, stamina } = runtime;
    const standing = { yaw: 0, pitch: 0, stance: 'standing', mayClimb: true } as const;
    expect(session.ledge.look(standing)?.route?.riseMetres).toBeGreaterThan(tuning.ledge.effort.freeRise);
    const before = { ...practised(runtime), stamina: stamina() };
    expect(runtime.grip()).toBe(true);
    expect(runtime.finish()).toBe(true);
    expect({ ...practised(runtime), stamina: stamina() }).toEqual(before);
  });

  it('teaches nothing for a high climb that content prices at nothing', () => {
    const content = baseRegistry();
    content.player.get('player')!.ledge.effort.staminaPerMetre = 0;
    const runtime = makeRuntime({ content });
    const before = practised(runtime);
    expect(runtime.grip()).toBe(true);
    expect(runtime.finish()).toBe(true);
    expect(runtime.session.body.pos[1]).toBeGreaterThan(HIGH);
    expect(practised(runtime)).toEqual(before);
  });

  it('replays a climb that taught to the same practice and places', () => {
    const live = makeRecorded();
    live.grip();
    live.finish();
    const replayed = replay(live.recording);
    const state = ({ session }: ReturnType<typeof makeRuntime>) => {
      const { practice, climbed: places } = session.character.snapshotState();
      return { practice, places };
    };
    expect(state(live).places.places).toHaveLength(1);
    expect(state(replayed)).toEqual(state(live));
  });
});

const BLOCK_METRES = 0.5;
const box = (min: Vec3, max: Vec3): ConvexPiece => convexPiece(boxSource({ min, max }));

/** A standing body facing -z, in blocks, over a floor whose top is at height 1. */
const standingBody = (): Body => ({
  pos: [0, 1, 0],
  vel: [0, 0, 0],
  halfWidth: tuning.halfWidth / BLOCK_METRES,
  height: tuning.height / BLOCK_METRES,
  onGround: true,
});

const heights = {
  standing: tuning.height / BLOCK_METRES,
  crouching: tuning.crouch.bodyHeightMetres / BLOCK_METRES,
};
const floor: SolidAt = (_x, y) => y === 0;
const STEP_BLOCKS = tuning.stepHeight / BLOCK_METRES;

/** A deck whose top is at 4, with a thin panel along its near edge, which alone reaches the body's face of it. */
const deck = box([-4, 1, -6], [4, 4, -1.12]);
const panel = box([-4, 3, -1.12], [4, 4, -1]);

/** The jump binding over vehicle pieces a case may change under the climber. */
const makeGrip = ({ affordable = true, stamina = 100, carried = (): number => 0 } = {}) => {
  const body = standingBody();
  let solids = solidsOver([deck, panel]);
  let amount = stamina;
  const ledge = new LedgeInput({
    tuning: () => tuning.ledge,
    blockSize: BLOCK_METRES,
    stepHeight: STEP_BLOCKS,
    heights,
    jumpSpeedMetres: () => tuning.jump,
    body: () => body,
    around: () => ({ isSolid: floor, vehicles: solids }),
    others: () => [],
    actor: () => ({ carriedKg: carried(), bodyMassKg: tuning.bodyMassKg, loadPace: 1, injuryPace: 1 }),
    handFree: () => true,
    stamina: () => ({ amount, maximum: 100, mayStart: true }),
    spend: (spent) => {
      amount -= affordable ? spent : 0;
      return affordable ? spent : 0;
    },
    crouch: () => 0,
    grip: () => undefined,
    settle: () => undefined,
    refused: () => undefined,
  });
  const standing = { yaw: 0, pitch: 0, stance: 'standing' as const, mayClimb: true };
  /** Returns whether the last of the ticks started a jump. */
  const tick = (edges: Partial<JumpGesture> = {}, count = 1): boolean => {
    let jumped = false;
    for (let i = 0; i < count; i++) {
      jumped = ledge.tick(
        1 / PHYSICS_RATE,
        { held: true, pressed: false, released: false, cancelled: false, ...edges },
        standing,
      ).jump;
    }
    return jumped;
  };
  return {
    body,
    ledge,
    standing,
    tick,
    press: () => tick({ pressed: true }),
    spent: () => stamina - amount,
    refused: (): string | undefined => {
      const hint = ledge.hint(standing);
      return hint?.kind === 'refused' ? hint.reason : undefined;
    },
    become: (pieces: readonly ConvexPiece[], build = 0) => {
      solids = solidsOver(pieces, 45, build);
    },
    /** Adds pieces of another build beside what is already there. */
    join: (pieces: readonly ConvexPiece[], build: number) => {
      const [first, second] = [solids, solidsOver(pieces, 45, build)];
      solids = {
        ...first,
        sweep: (...args) => {
          const [a, b] = [first.sweep(...args), second.sweep(...args)];
          return a && b && b.fraction < a.fraction ? b : (a ?? b);
        },
        overlaps: (...args) => first.overlaps(...args) || second.overlaps(...args),
        overlapping: (...args) => [...first.overlapping(...args), ...second.overlapping(...args)],
      };
    },
  };
};

/** Just in front of the panel, so what appears there becomes the nearest thing to grip. */
const inFront = (top: number) => box([-4, 1, -1], [4, top, -0.85]);

describe('the grip on a ledge', () => {
  it.each([
    ['a lower edge of the same build', 3.2, 0],
    ['an edge of another build', 4, 1],
  ] as const)('starts no climb on %s that appears beside the one pressed on', (_case, top, build) => {
    const { ledge, tick, press, join } = makeGrip();
    press();
    join([inFront(top)], build);
    tick({}, holdTicks);
    expect(ledge.climbing).toBe(false);
  });

  it.each([
    ['is taken away from the deck behind it', [deck], 0],
    ['turns out to belong to another build', [deck, panel], 1],
  ] as const)('ends the climb where what holds it %s', (_case, pieces, build) => {
    const { ledge, tick, press, become, body } = makeGrip();
    press();
    tick({}, holdTicks);
    expect(ledge.climbing).toBe(true);
    become(pieces, build);
    tick();
    expect(ledge.climbing).toBe(false);
    expect(body.pos[1]).toBeLessThan(4);
  });

  it('turns from short of breath to too laden as the load grows, never back', () => {
    let carriedKg = 0;
    const { refused } = makeGrip({ stamina: 1, carried: () => carriedKg });
    const reasons = [0, 5, 10, 20, 40, 80, 160, 320].map((kg) => {
      carriedKg = kg;
      return refused();
    });
    const changes = reasons.filter((reason, index) => reason !== reasons[index - 1]);
    expect(changes).toEqual(['tooTired', 'tooLaden']);
  });

  it('starts no climb that could not be paid for in full', () => {
    const { ledge, tick, press } = makeGrip({ affordable: false });
    press();
    tick({}, holdTicks);
    expect(ledge.climbing).toBe(false);
  });

  it('starts no climb on a grip taken away while the press waits', () => {
    const { ledge, tick, press, become } = makeGrip();
    press();
    become([deck]);
    tick({}, holdTicks);
    expect(ledge.climbing).toBe(false);
  });

  it.each([
    ['with the rear of the body on the deck', 0.2],
    ['with only the back edge of the body on the deck', 0.45],
  ])('climbs down what it offers %s and the middle past the rim', (_case, past) => {
    const { body, ledge, tick, press, standing } = makeGrip();
    body.pos = [0, 4, -1 + past];
    Object.assign(standing, { yaw: Math.PI, pitch: -1 });
    expect(ledge.hint(standing)).toEqual({ kind: 'down' });
    press();
    tick({}, holdTicks);
    expect(ledge.climbing).toBe(true);
    tick({}, 300);
    expect(body.pos[1]).toBeLessThan(1.1);
  });

  it('jumps and charges nothing when let go on the very tick the climb would start', () => {
    const { ledge, tick, press, spent } = makeGrip();
    press();
    tick({}, holdTicks - 1);
    expect(tick({ held: false, released: true })).toBe(true);
    expect(ledge.pending).toBe(false);
    expect(spent()).toBe(0);
  });

  it('jumps for a tap that came and went before the press now held, both between two ticks', () => {
    const { ledge, tick } = makeGrip();
    expect(tick({ pressed: true, released: true })).toBe(true);
    expect(ledge.pending).toBe(false);
  });

  it('gives no push off a grip that is gone', () => {
    const { ledge, tick, press, become, body } = makeGrip();
    press();
    tick({}, holdTicks + 30);
    tick({ held: false, released: true });
    expect(ledge.pending).toBe(true);
    become([deck]);
    tick({ pressed: true });
    expect(body.vel[2]).toBe(0);
  });
});

/** A wedge rising away from the body at 30 degrees, from the floor at z = 0. */
const slope = ((): ConvexPiece => {
  const top = 1 + 6 * Math.tan(Math.PI / 6);
  return convexPiece({
    vertices: [
      [-3, 1, 0],
      [3, 1, 0],
      [-3, 1, -6],
      [3, 1, -6],
      [-3, top, -6],
      [3, top, -6],
    ],
    faces: [
      [0, 2, 3, 1],
      [2, 4, 5, 3],
      [0, 1, 5, 4],
      [0, 4, 2],
      [1, 3, 5],
    ],
  });
})();

describe('a landing', () => {
  const restOn = (pieces: readonly ConvexPiece[], z: number, near: number) =>
    landingHeight(
      {
        body: standingBody(),
        toward: [0, -1],
        lookingDown: false,
        stance: 'standing',
        heights,
        tuning: tuning.ledge,
        blockSize: BLOCK_METRES,
        stepHeight: STEP_BLOCKS,
        around: { isSolid: floor, vehicles: solidsOver(pieces) },
      },
      { x: 0, z },
      near,
    );
  const slab = box([-4, 1, -6], [4, 4, -1]);
  /** 40 cm above the deck and 5 cm thick. */
  const rail = box([-4, 4, -1.75], [4, 4.8, -1.65]);

  it('rests on one walkable plane, never on a narrow rail above a deck', () => {
    expect(restOn([slab], -2.2, 4)).toBeCloseTo(4, 1);
    // Under the middle, then between the middle and the front corners.
    expect(restOn([slab, rail], -1.7, 4)).toBeUndefined();
    expect(restOn([slab, rail], -2.2, 4)).toBeUndefined();
    expect(restOn([slope], -3, 1 + 3 * Math.tan(Math.PI / 6))).toBeGreaterThan(2.7);
    // One corner of a flat top is missing.
    const notched = [box([-4, 1, -6], [0.2, 4, -1]), box([0.2, 1, -6], [4, 4, -1.9])];
    expect(restOn(notched, -1.7, 4)).toBeCloseTo(4, 1);
  });
});

describe('looking down at a rise', () => {
  /** Steps of one block going down ahead, from a landing six blocks up. */
  const stairs: SolidAt = (_x, y, z) => y === 0 || (y >= 1 && y <= Math.min(6, 7 + z));

  it('climbs a wall in reach and jumps at once before a taller one or down a stair', () => {
    const low = makeRuntime();
    low.lookDown();
    low.advance();
    expect(low.grip()).toBe(true);
    expect(low.finish()).toBe(true);
    expect(low.session.body.pos[1]).toBeCloseTo(1 + HIGH, 1);

    for (const scene of [{ isSolid: platform(12) }, { isSolid: stairs, spawn: [0, 7, 0] as Vec3 }]) {
      const { session, press, advance, lookDown } = makeRuntime(scene);
      lookDown();
      advance(PHYSICS_RATE);
      press();
      advance();
      expect(session.body.onGround).toBe(false);
    }
  });

  it('takes a face too steep to stand on for a drop, not for floor to walk down', () => {
    const { ledge, become, body } = makeGrip();
    // A deck whose front falls three blocks in one, as a windscreen does.
    const sheared = transformSource(boxSource({ min: [-4, 1, -4], max: [4, 4, 4] }), ([x, y, z]) => [
      x,
      y,
      z < 0 ? z + (y - 1) / 3 : z,
    ]);
    become([convexPiece(sheared)]);
    body.pos = [0, 4, -2.2];
    const found = ledge.look({ yaw: 0, pitch: -1.2, stance: 'standing', mayClimb: true });
    expect(found?.route?.down ?? found?.down).toBe(true);
  });
});
