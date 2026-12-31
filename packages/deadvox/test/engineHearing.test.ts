/**
 * What the dead do about a running engine (`packages/deadvox/DESIGN.md`, "Senses and AI"), against a made-up engine:
 * what a build sounds like is `vehicleEngineNoise.test.ts`.
 */
import { requireDayCycle } from '@skelly/engine/content';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { engineSourceKey } from '@skelly/engine/internal/core/vehicleNoise.ts';
import { type Actor, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type SolidAt, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const registry = baseRegistry();
const SHAMBLER = registry.actors.get('shambler')!;
const SCALE = makeScale(0.5);
const STEP = 1 / 30;

const HOME: Vec3 = [0, 1, 0];
/** Ten metres along x from where the listeners stand. */
const PARKED: Vec3 = [20, 1, 0];
const GAP_METRES = 10;
const LOUD = SHAMBLER.agent!.hearingModel.loudNoiseRadiusMetres;
/** Loud enough to be acted on at once, and heard near across the gap. */
const RADIUS = Math.max((2 * GAP_METRES) / SHAMBLER.agent!.hearing, LOUD);

const quickToForget = {
  ...SHAMBLER,
  agent: {
    ...SHAMBLER.agent!,
    hearingModel: { ...SHAMBLER.agent!.hearingModel, refusalSuspicionSimSeconds: simSeconds(STEP / 2) },
  },
};

const engine = () => ({ key: engineSourceKey(1), start: 1, pos: [...PARKED] as Vec3, radiusMetres: RADIUS });

/** A parked car's cells, around where its engine sounds. */
const carAt =
  ([ex, , ez]: Vec3) =>
  (x: number, y: number, z: number): boolean =>
    y >= 1 && y <= 3 && Math.abs(x + 0.5 - ex) <= 2 && Math.abs(z + 0.5 - ez) <= 4;

/** The step a horde is moved on by, beside its members' own ticks. */
const BACKGROUND = 0.5;

const world = ({
  walls = () => false,
  horde = false,
  background = false,
  type = SHAMBLER,
}: {
  type?: typeof SHAMBLER;
  walls?: SolidAt;
  horde?: boolean;
  /** The player is far enough off that the listener moves on the distant tier. */
  background?: boolean;
} = {}) => {
  const sounding = engine();
  const state = { running: true, noises: [] as NonNullable<PlayerSense['noises']> };
  const ownCell = (x: number, y: number, z: number) => carAt(sounding.pos)(x, y, z);
  const solid: SolidAt = (x, y, z) => y === 0 || walls(x, y, z) || (state.running && ownCell(x, y, z));
  const sense = (): PlayerSense => ({
    pos: [1000, 1, 1000],
    facing: [0, 0, 1],
    movement: 'still',
    lit: false,
    lightSeenFrom: 40,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
    stance: 'standing',
    soundSources: state.running ? [{ ...sounding, ownCell }] : [],
    noises: state.noises,
  });
  const createSystem = () =>
    new ActorSystem({
      player: sense,
      isSolid: solid,
      isOpaque: solid,
      isSoundBlocking: solid,
      dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
      blockSize: SCALE.blockSize,
      physics: physicsFor(SCALE),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      activeActorRadiusMetres: background ? 100 : 10_000,
      hurtPlayer: () => undefined,
    });
  const game = {
    sounding,
    state,
    system: createSystem(),
    time: 0,
    actor: (): Actor => ([...game.system.store.entries()][0] as [number, Actor])[1],
    agent: () => game.actor().agent!,
    metresOff: (): number => {
      const { pos } = game.actor().body;
      return Math.hypot(pos[0] - sounding.pos[0], pos[2] - sounding.pos[2]) * SCALE.blockSize;
    },
    /** Steps until `done`, for at most `seconds` of simulated time; whether it came. */
    until(done: () => boolean, seconds: number): boolean {
      for (let spent = 0; spent < seconds; spent += STEP) {
        if (done()) {
          return true;
        }
        const before = Math.floor(game.time / BACKGROUND);
        game.time += STEP;
        // As play ticks them: a distant listener is left to the background step.
        game.system.tick(STEP, game.time, undefined, 'active');
        if (Math.floor(game.time / BACKGROUND) > before) {
          game.system.tickBackground(BACKGROUND, game.time);
        }
      }
      return done();
    },
    /** A save of the actors, read back into a new system. */
    reload() {
      const snapshot = game.system.snapshotState();
      game.system = createSystem();
      game.system.restoreState(snapshot, (id) => registry.actors.get(id));
    },
  };
  if (horde) {
    game.system.addHorde('listeners', SHAMBLER, HOME, 1);
  } else {
    game.system.add(type, HOME, [-1, 0, 0]);
  }
  return game;
};
type Game = ReturnType<typeof world>;

const groupOf = (game: Game) => game.system.snapshotState().hordes.find(({ id }) => id === 'listeners')!;

const drawn = (game: Game): boolean => game.agent().engine !== undefined;
const usedToIt = (game: Game): boolean => game.agent().familiar.length > 0;
/** Draws the listener to the engine and lets it find nothing there; whether both came. */
const findsNothing = (game: Game): boolean => game.until(() => drawn(game), 5) && game.until(() => usedToIt(game), 60);

/**
 * Lets the listener wander off the car it found nothing at; whether it did. Standing there it would arrive the moment
 * it was drawn, which nothing could see.
 */
const wandersOff = (game: Game): boolean =>
  game.until(() => game.metresOff() > GAP_METRES / 2 && game.agent().mode === 'idle', 600);

const restart = ({ sounding }: Game): void => {
  sounding.start += 1;
};
const driveOff = ({ sounding }: Game): void => {
  sounding.pos[2] += (TEST_SENSE_TUNING.engine.renewMetres * 1.1) / SCALE.blockSize;
};
const growLouder = ({ sounding }: Game): void => {
  sounding.radiusMetres *= TEST_SENSE_TUNING.engine.renewRadiusFactor * 1.1;
};

describe('one of the dead and a running engine', () => {
  it('walks to a parked one, loses interest in it, and is not drawn by it again', () => {
    const game = world();
    expect(findsNothing(game)).toBe(true);
    expect(game.metresOff()).toBeLessThan(GAP_METRES / 2);
    expect(wandersOff(game)).toBe(true);
    expect(game.until(() => drawn(game), 60)).toBe(false);
  });

  it.each([
    ['restarted', restart],
    ['driven off', driveOff],
    ['grown louder', growLouder],
  ])('is drawn again by one %s', (_how, change) => {
    const game = world();
    expect(findsNothing(game)).toBe(true);
    expect(wandersOff(game)).toBe(true);
    expect(game.until(() => drawn(game), 5)).toBe(false);
    change(game);
    expect(game.until(() => drawn(game), 5)).toBe(true);
  });

  it('goes on to where a moving one was last heard, and there is done with it', () => {
    const game = world();
    expect(game.until(() => drawn(game), 5)).toBe(true);
    game.sounding.pos[2] += 8;
    const left: Vec3 = [...game.sounding.pos];
    expect(game.until(() => game.agent().lastPerceived![2] === left[2], 2)).toBe(true);
    game.state.running = false;
    expect(game.until(() => game.agent().mode === 'search', 60)).toBe(true);
    const { pos } = game.actor().body;
    expect(Math.hypot(pos[0] - left[0], pos[2] - left[2]) * SCALE.blockSize).toBeLessThan(GAP_METRES / 3);
  });

  it('leaves the engine for a shot heard as clearly', () => {
    const game = world();
    expect(game.until(() => drawn(game), 5)).toBe(true);
    const shot: Vec3 = [0, 1, 16];
    game.state.noises = [{ id: 1, pos: shot, radiusMetres: RADIUS, expiresAt: game.time + 1 }];
    game.until(() => !drawn(game), 1);
    expect(game.agent()).toMatchObject({ mode: 'investigate', lastPerceived: shot });
  });

  it.each([
    ['as it does any quiet noise', SHAMBLER],
    ['though its suspicion is shorter than a listen', quickToForget],
  ])('refuses a quiet idling one once, %s, then goes to it and is done with it', (_how, type) => {
    const game = world({ type });
    game.sounding.radiusMetres = LOUD * 0.9;
    expect(game.until(() => game.agent().refusedAt !== undefined, 20)).toBe(true);
    expect(game.agent().familiar).toEqual([]);
    expect(game.until(() => drawn(game), 5)).toBe(true);
    // Taken up at once, as another noise heard while suspicious is.
    expect(game.agent().mode).toBe('investigate');
    expect(game.until(() => usedToIt(game), 60)).toBe(true);
    expect(game.metresOff()).toBeLessThan(GAP_METRES / 2);
  });

  it('gives up on one it cannot get to, though it hears it all along', () => {
    // Shut in a yard the engine is heard over the walls of.
    const ring: SolidAt = (x, y, z) => y <= 8 && Math.max(Math.abs(x), Math.abs(z)) === 3;
    const game = world({ walls: ring });
    game.sounding.radiusMetres = RADIUS / TEST_SENSE_TUNING.wall.hearingRangeScale;
    expect(game.until(() => drawn(game), 5)).toBe(true);
    expect(game.until(() => usedToIt(game), SHAMBLER.agent!.stimulusMemorySimSeconds + 10)).toBe(true);
    expect(game.until(() => drawn(game), 10)).toBe(false);
  });

  it('walks on from a bearing to a far one, on the distant tier too', () => {
    const game = world({ background: true });
    // Far enough past where it is heard near that a whole bearing walked leaves it there.
    const { hearing, hearingModel } = SHAMBLER.agent!;
    game.sounding.pos[0] = ((hearingModel.farMultiplier - 0.2) * RADIUS * hearing) / SCALE.blockSize;
    expect(game.until(() => drawn(game), 5)).toBe(true);
    expect(game.actor().tier).toBe('background');
    expect(game.agent().investigationTier).toBe('far');
    expect(game.until(() => usedToIt(game), 600)).toBe(true);
    expect(game.metresOff()).toBeLessThan(GAP_METRES / 2);
  });

  it('gives up on one it cannot get to in its own time, whatever else it half hears', () => {
    const ring: SolidAt = (x, y, z) => y <= 8 && Math.max(Math.abs(x), Math.abs(z)) === 3;
    const game = world({ walls: ring });
    const { hearing } = SHAMBLER.agent!;
    const { hearingRangeScale } = TEST_SENSE_TUNING.wall;
    game.sounding.radiusMetres = RADIUS / hearingRangeScale;
    expect(game.until(() => drawn(game), 5)).toBe(true);
    // A loud noise, again and again, too far off to leave the engine for.
    const far: Vec3 = [0, 1, (1.5 * RADIUS * hearing * hearingRangeScale) / SCALE.blockSize];
    let id = 0;
    const clatter = (): void => {
      if (game.time >= id) {
        id += 1;
        game.state.noises = [{ id, pos: far, radiusMetres: RADIUS, expiresAt: game.time + 1 }];
      }
    };
    const givenUp = (): boolean => {
      clatter();
      return usedToIt(game);
    };
    expect(game.until(givenUp, SHAMBLER.agent!.stimulusMemorySimSeconds + 10)).toBe(true);
    // The noise was in earshot all along: free of the engine, the listener goes after it.
    const after = (): boolean => {
      clatter();
      return game.agent().investigationTier === 'far';
    };
    expect(game.until(after, 10)).toBe(true);
  });

  it('carries on through a save, on its way and after', () => {
    const game = world();
    expect(game.until(() => drawn(game), 5)).toBe(true);
    game.reload();
    expect(drawn(game)).toBe(true);
    expect(game.until(() => usedToIt(game), 60)).toBe(true);
    expect(wandersOff(game)).toBe(true);
    game.reload();
    expect(game.until(() => drawn(game), 30)).toBe(false);
  });
});

describe('a horde and a running engine', () => {
  const following = (game: Game): boolean => groupOf(game).followed?.source === game.sounding.key;
  const doneWithIt = (game: Game): boolean => groupOf(game).habituated.length > 0;

  it('goes to a parked one, loses interest in it, and is drawn again when it is restarted', () => {
    const game = world({ horde: true });
    expect(game.until(() => following(game), 5)).toBe(true);
    expect(game.until(() => doneWithIt(game), 60)).toBe(true);
    expect(game.metresOff()).toBeLessThan(GAP_METRES / 2);
    game.reload();
    expect(game.until(() => following(game), 30)).toBe(false);
    game.sounding.start += 1;
    expect(game.until(() => following(game), 5)).toBe(true);
  });

  /** Where an engine as loud as `RADIUS` is heard only as a bearing. */
  const farMetres = (SHAMBLER.agent!.hearingModel.farMultiplier - 0.2) * RADIUS * SHAMBLER.agent!.hearing;

  it.each([
    ['heard near, goes for the new run', GAP_METRES, RADIUS],
    ['known by a bearing, takes a new one', farMetres, RADIUS],
    ['not even where it does not hear it', GAP_METRES, 1],
  ])('owes a restarted engine nothing of its stall: %s', (_what, metres, radiusMetres) => {
    const ring: SolidAt = (x, y, z) => y <= 8 && Math.max(Math.abs(x), Math.abs(z)) === 3;
    const game = world({ walls: ring, horde: true });
    const { hordeArrivalStallSimSeconds } = SHAMBLER.agent!;
    game.sounding.pos[0] = metres / SCALE.blockSize;
    game.sounding.radiusMetres = RADIUS / TEST_SENSE_TUNING.wall.hearingRangeScale;
    const stalled = (): number => groupOf(game).approach?.stalledSimSeconds ?? 0;
    expect(game.until(() => stalled() >= hordeArrivalStallSimSeconds - 2 * BACKGROUND, 120)).toBe(true);
    game.reload();
    expect(groupOf(game).followed?.start).toBe(game.sounding.start);
    restart(game);
    game.sounding.radiusMetres = radiusMetres / TEST_SENSE_TUNING.wall.hearingRangeScale;
    if (radiusMetres === RADIUS) {
      // At the horde's next step, not once it has given up on the old run.
      expect(game.until(() => groupOf(game).followed?.start === game.sounding.start, BACKGROUND)).toBe(true);
      expect(stalled()).toBeLessThan(hordeArrivalStallSimSeconds / 2);
    }
    expect(game.until(() => doneWithIt(game), 4 * BACKGROUND)).toBe(false);
  });

  it('leaves the engine for a shot heard as clearly', () => {
    const game = world({ horde: true });
    expect(game.until(() => following(game), 5)).toBe(true);
    const shot: Vec3 = [0, 1, 16];
    game.state.noises = [{ id: 1, pos: shot, radiusMetres: RADIUS, expiresAt: game.time + 2 }];
    expect(game.until(() => !following(game), 2)).toBe(true);
    expect(groupOf(game).target).toEqual(shot);
  });
});
