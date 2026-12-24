import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import type { ObstacleBlow } from '@skelly/engine/internal/core/actorSystem.ts';
import { rayBox } from '@skelly/engine/internal/core/raycast.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { type Actor, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import type { SoundEmission } from '@skelly/engine/sound';
import { type BashOutcome, BlockEntities, makeScale, type SolidAt, type Vec3, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { fixtureMaterials, fixtureSounds } from './economyFixtures.ts';
import { bodyStrikeClass, withMeleeClasses } from './fixtures/bodyStrike.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

// A member bashing a door at the sound still has something to attack there, so its horde keeps the commitment.
const { registry, issues } = buildRegistry([
  ...baseContentSources(),
  {
    source: 'horde-bash-fixture',
    data: {
      furnitureMaterials: [{ ...fixtureMaterials()[0], id: 'bash_fixture' }],
      sounds: fixtureSounds(),
      furniture: [
        {
          id: 'bash_door',
          name: 'Bash door',
          size: [2, 4, 1],
          color: '#777777',
          material: 'bash_fixture',
          breach: { minimumStrength: 100, durability: 100 },
          door: { methods: {}, handlingSimSeconds: 0.5 },
        },
      ],
    },
  },
]);
const SHAMBLER = registry.actors.get('shambler')!;
const SCALE = makeScale(0.5);
const FLOOR: SolidAt = (_x, y) => y === 0;
const BACKGROUND_SIM_SECONDS = 0.5;

it('builds the bash fixture without issues', () => {
  expect(issues).toEqual([]);
});

const { hordeArrivalStallSimSeconds, hordeResistedBashHoldSimSeconds } = SHAMBLER.agent!;
/** Long enough to reach the door and outlast both the resisted hold and several stall times. */
const TOTAL_SIM_SECONDS = 10 + hordeResistedBashHoldSimSeconds + 3 * hordeArrivalStallSimSeconds;

/**
 * One shambler drawn by a hum beyond a door it bashes, every blow ending as `outcome`, until `TOTAL_SIM_SECONDS`:
 * where it stands, how many blows it landed and when its horde first left the sound, if it did.
 */
const bashAtDoor = (
  outcome: BashOutcome,
  {
    restoreAfterFirstBlow = false,
    seconds = TOTAL_SIM_SECONDS,
    attack,
    distant = false,
    leaveMidWindup = false,
    answer = {},
  }: {
    restoreAfterFirstBlow?: boolean;
    seconds?: number;
    /** A source that content says is attacked: where it sounds and the box struck. */
    attack?: { pos: Vec3; min: Vec3; max: Vec3 };
    /** The player is so far off that the member is only stepped by the distant tier. */
    distant?: boolean;
    /** The player stands in front of the member, and is far off from the moment it winds up a blow at them. */
    leaveMidWindup?: boolean;
    /** What the attacked source does back to its striker; the run ends with the tick of the first harmful blow. */
    answer?: Pick<ObstacleBlow, 'harm'>;
  } = {},
) => {
  // A wall along z = 0 whose only gap, x = 4 to x = 5, a door fills; the hum sounds beyond it.
  const entities = new BlockEntities(registry);
  entities.add({ type: 'bash_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' });
  const solid: SolidAt = (x, y, z) =>
    FLOOR(x, y, z) || (z === 0 && y >= 1 && y <= 4 && (x < 4 || x > 5)) || entities.isSolid(x, y, z);
  const home: Vec3 = [5, 1, 6];
  const hum = {
    key: 'fixture-plant',
    pos: attack?.pos ?? ([5, 1, -14] as Vec3),
    radiusMetres: 20 / SHAMBLER.agent!.hearing,
    start: 1,
    ...(attack ? { attack: { min: attack.min, max: attack.max } } : {}),
  };
  // Exercise harmful blows outside the radius and the resisted cap inside it.
  const hordeArrivalRadiusMetres = outcome === 'damaged' ? 2 : (home[2] - hum.pos[2]) * SCALE.blockSize;
  const type = { ...SHAMBLER, agent: { ...SHAMBLER.agent!, hordeArrivalRadiusMetres } };
  let playerNear = leaveMidWindup;
  let leftMidWindup = false;
  const sense = (): PlayerSense => ({
    pos: playerNear ? [home[0], home[1], home[2] - 1] : [1000, 1, 1000],
    facing: [0, 0, 1],
    movement: 'still',
    lit: false,
    lightSeenFrom: 40,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
    stance: 'standing',
    soundSources: [hum],
  });
  let blows = 0;
  let elapsed = 0;
  let strikes = 0;
  let endSimSeconds = seconds;
  const blowTimes: number[] = [];
  const strikeTimes: number[] = [];
  /** For each blow on the source, whether the line the member faced along met what it struck. */
  const strikesFaced: boolean[] = [];
  const createSystem = () =>
    new ActorSystem({
      player: sense,
      isSolid: solid,
      isOpaque: solid,
      isSoundBlocking: FLOOR,
      dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
      blockSize: SCALE.blockSize,
      physics: physicsFor(SCALE),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      // Near, the member stays on the active tier though the player is far out of sense.
      activeActorRadiusMetres: distant ? 40 : 10_000,
      hurtPlayer: () => undefined,
      bashObstacle: () => {
        blows += 1;
        blowTimes.push(elapsed);
        return { outcome, shoved: false };
      },
      bashableAhead: (ahead) => entities.pieceTouching(ahead) !== undefined,
      strikePiece: () => {
        strikes += 1;
        strikeTimes.push(elapsed);
        const [[, { body, facing }]] = [...system.store.entries()] as [[number, Actor]];
        const { min, max } = attack!;
        const level: Vec3 = [body.pos[0], (min[1] + max[1]) / 2, body.pos[2]];
        strikesFaced.push(
          rayBox({ min, max }, level, [facing[0], 0, facing[2]], Number.POSITIVE_INFINITY) !== undefined,
        );
        if (answer.harm) {
          endSimSeconds = elapsed;
        }
        return { outcome, shoved: false, ...answer };
      },
    });
  let system = createSystem();
  system.addHorde('bash-fixture', type, home, 1);
  const horde = () => system.snapshotState().hordes.find(({ id }) => id === 'bash-fixture')!;
  const framesPerBackground = Math.round(BACKGROUND_SIM_SECONDS * 60);
  let nowSimSeconds = 0;
  let leftSoundAt: number | undefined;
  let heard = false;
  let restored = false;
  for (let frame = 0; frame / 60 < endSimSeconds; frame++) {
    elapsed = frame / 60;
    // As in play: a whole step would also walk a distant member at the near tier's rate.
    if (distant) {
      system.tickActive(1 / 60);
    } else {
      system.tick(1 / 60);
    }
    if (playerNear && [...system.store.entries()].some(([, actor]) => (actor as Actor).attackWindup > 0)) {
      playerNear = false;
      leftMidWindup = true;
    }
    if (restoreAfterFirstBlow && blows === 1 && !restored) {
      const snapshot = system.snapshotState();
      system = createSystem();
      system.restoreState(snapshot, (id) => (id === type.id ? type : registry.actors.get(id)));
      restored = true;
    }
    if (frame % framesPerBackground === 0) {
      nowSimSeconds += BACKGROUND_SIM_SECONDS;
      system.tickBackground(BACKGROUND_SIM_SECONDS, nowSimSeconds);
      heard ||= horde().mode === 'noise';
      if (leftSoundAt === undefined && heard && horde().mode !== 'noise') {
        leftSoundAt = nowSimSeconds;
        break;
      }
    }
  }
  const [[, member]] = [...system.store.entries()] as [[number, Actor]];
  const metres = Math.hypot(member!.body.pos[0] - hum.pos[0], member!.body.pos[2] - hum.pos[2]) * SCALE.blockSize;
  return {
    member: member!,
    metres,
    hordeArrivalRadiusMetres,
    blows,
    strikes,
    blowTimes,
    strikeTimes,
    strikesFaced,
    leftMidWindup,
    leftSoundAt,
    horde: horde(),
  };
};

it('keeps a horde committed to a hum while a member damages the door that holds it from the source', () => {
  const { member, metres, hordeArrivalRadiusMetres, blows, leftSoundAt, horde } = bashAtDoor('damaged');

  expect(member.body.pos[2]).toBeGreaterThan(0);
  expect(metres).toBeGreaterThan(hordeArrivalRadiusMetres);
  expect(blows).toBeGreaterThan(TOTAL_SIM_SECONDS / hordeArrivalStallSimSeconds);
  expect(leftSoundAt).toBeUndefined();
  expect(horde).toMatchObject({ mode: 'noise', habituated: [] });
});

it('spaces noise-mode blows by the content interval even across a save and restore', () => {
  const interval = SHAMBLER.agent!.obstacleBashIntervalSimSeconds.noise!;
  const { blowTimes } = bashAtDoor('damaged', { restoreAfterFirstBlow: true, seconds: 10 + interval * 4 });
  expect(blowTimes.length).toBeGreaterThan(1);
  for (let index = 1; index < blowTimes.length; index++) {
    expect(blowTimes[index]! - blowTimes[index - 1]! + 1e-6).toBeGreaterThanOrEqual(interval);
  }
});

it('lets a horde give up a hum once blows that do the door no harm have held it past the resisted hold', () => {
  const { member, metres, hordeArrivalRadiusMetres, leftSoundAt } = bashAtDoor('resisted');

  // Still at the door inside the arrival radius, so it settled there rather than getting through.
  expect(member.body.pos[2]).toBeGreaterThan(0);
  expect(metres).toBeLessThanOrEqual(hordeArrivalRadiusMetres);
  expect(leftSoundAt).toBeDefined();
  expect(leftSoundAt).toBeGreaterThanOrEqual(hordeResistedBashHoldSimSeconds);
});

/** The door's own cells, sounding, as something a group attacks. */
const soundingDoor = { pos: [5, 1, 0.5] as Vec3, min: [4, 1, 0] as Vec3, max: [6, 5, 1] as Vec3 };

it('keeps a group striking what it attacks while the blows tell, though it has arrived', () => {
  const { strikes, leftSoundAt, horde } = bashAtDoor('damaged', { attack: soundingDoor });

  expect(strikes).toBeGreaterThan(1);
  expect(leftSoundAt).toBeUndefined();
  expect(horde).toMatchObject({ mode: 'noise', habituated: [] });
});

it('gets used to what it attacks once blows that do it no harm have held it past the resisted hold', () => {
  const { strikes, leftSoundAt, horde } = bashAtDoor('resisted', { attack: soundingDoor });

  expect(strikes).toBeGreaterThan(1);
  expect(leftSoundAt).toBeGreaterThanOrEqual(hordeResistedBashHoldSimSeconds);
  expect(horde.habituated.map(({ source }) => source)).toEqual(['fixture-plant']);
});

it('gets used to what it attacks but cannot reach, without striking it', () => {
  const roof = { pos: [5, 1, 3] as Vec3, min: [5, 20, 3] as Vec3, max: [6, 23, 4] as Vec3 };
  const { strikes, leftSoundAt, horde } = bashAtDoor('damaged', { attack: roof });

  expect(strikes).toBe(0);
  expect(leftSoundAt).toBeDefined();
  expect(horde.habituated.map(({ source }) => source)).toEqual(['fixture-plant']);
});

it('strikes what it attacks as often with the player far off as near', () => {
  const gaps = (distant: boolean) => {
    const { strikeTimes, member } = bashAtDoor('damaged', { attack: soundingDoor, distant });
    expect(member.tier).toBe(distant ? 'background' : 'active');
    expect(strikeTimes.length).toBeGreaterThan(2);
    return (strikeTimes.at(-1)! - strikeTimes[0]!) / (strikeTimes.length - 1);
  };
  expect(gaps(true)).toBeCloseTo(gaps(false), 1);
});

it.each([
  ['near', false],
  ['far off', true],
])('is hurt by what strikes back at it in the tick of its blow, with the player %s', (_, distant) => {
  const health = ({ regions }: Actor) => Object.values(regions).reduce((sum, left) => sum + left, 0);
  const unhurt = bashAtDoor('damaged', { attack: soundingDoor, distant, seconds: 1 });
  const hurt = bashAtDoor('damaged', {
    attack: soundingDoor,
    distant,
    answer: { harm: { damage: 1, kind: 'heat' } },
  });

  expect(hurt.member.tier).toBe(distant ? 'background' : 'active');
  expect(hurt.strikes).toBe(1);
  expect(health(hurt.member)).toBeLessThan(health(unhurt.member));
});

it('gives up what it cannot reach with the player far off, without striking it', () => {
  const roof = { pos: [5, 1, 3] as Vec3, min: [5, 20, 3] as Vec3, max: [6, 23, 4] as Vec3 };
  const { member, strikes, leftSoundAt, horde } = bashAtDoor('damaged', { attack: roof, distant: true });

  expect(member.tier).toBe('background');
  expect(strikes).toBe(0);
  expect(leftSoundAt).toBeDefined();
  expect(horde.habituated.map(({ source }) => source)).toEqual(['fixture-plant']);
});

/** A source beside where the member starts, on the side `side` of it along z. */
const besideHome = (side: number) => {
  const z = 6 + side * 0.9;
  return { pos: [5, 1, z] as Vec3, min: [4, 1, z - 0.2] as Vec3, max: [6, 5, z + 0.2] as Vec3 };
};

it('strikes a source though the player left the near tier with a blow at them still winding up', () => {
  const { member, strikes, leftMidWindup } = bashAtDoor('damaged', {
    attack: besideHome(1),
    distant: true,
    leaveMidWindup: true,
  });

  expect(leftMidWindup).toBe(true);
  expect(member.tier).toBe('background');
  expect(member.attackWindup).toBe(0);
  expect(strikes).toBeGreaterThan(0);
});

// The member starts within reach, so nothing but the hold itself can turn it; the two sides rule out a lucky facing.
it.each([
  ['ahead of', 1],
  ['behind', -1],
])('strikes only once it has turned to what sounds %s where it was looking', (_, side) => {
  const beside = besideHome(side);
  const { member, strikes, strikesFaced } = bashAtDoor('damaged', { attack: beside, seconds: 8 });

  expect(strikes).toBeGreaterThan(0);
  expect(strikesFaced).not.toContain(false);
  const toward = [beside.pos[0] - member.body.pos[0], beside.pos[2] - member.body.pos[2]];
  expect((member.facing[0] * toward[0]! + member.facing[2] * toward[1]!) / Math.hypot(...toward)).toBeGreaterThan(0.95);
});

const BASH_STRIKE = 'horde_bash_strike';

/** Sounds played while one shambler bashes the door with a strike of `impulse`. */
const actorBashSounds = (impulse: number) => {
  const played: SoundEmission[] = [];
  let session: ReturnType<typeof createSession>;
  const solid: SolidAt = (x, y, z) =>
    FLOOR(x, y, z) || (z === 0 && y >= 1 && y <= 4 && (x < 4 || x > 5)) || session.inventory.entities.isSolid(x, y, z);
  session = createSession({
    registry: withMeleeClasses(registry, bodyStrikeClass(BASH_STRIKE, { impulse })),
    actorFigureFiles: stackActorFigureFiles(registry),
    world: new World(),
    isSolid: solid,
    isOpaque: () => false,
    scale: SCALE,
    seed: 5,
    start: 43_200,
    spawn: [5, 1, -3],
    ready: () => false,
    actorReady: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: (sound) => played.push(sound) },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.inventory.entities.add({ type: 'bash_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' });
  session.actors.add({ ...SHAMBLER, bashStrike: BASH_STRIKE }, [5, 1, 6], [0, 0, -1]);
  for (let frame = 0; frame < 60 * 20; frame++) {
    session.actors.tick(1 / 60, frame / 60);
  }
  return played;
};

it('plays outcome-specific noisy sounds for actor bashes', () => {
  const sounds = registry.furnitureMaterials.get('bash_fixture')!.blowSounds;
  const resisted = actorBashSounds(5);
  expect(resisted.some(({ event, emittedAsNoise }) => event === sounds.noDamage && emittedAsNoise)).toBe(true);
  expect(resisted.some(({ event }) => event === sounds.damage)).toBe(false);
  const damaged = actorBashSounds(100);
  expect(damaged.some(({ event, emittedAsNoise }) => event === sounds.damage && emittedAsNoise)).toBe(true);
  expect(damaged.some(({ event }) => event === sounds.noDamage)).toBe(false);
});
