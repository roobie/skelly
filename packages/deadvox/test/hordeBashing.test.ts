import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { createSession, IDLE } from '@skelly/engine/session';
import { type Actor, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import type { SoundEmission } from '@skelly/engine/sound';
import { type BashOutcome, BlockEntities, makeScale, type SolidAt, type Vec3, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { fixtureMaterials, fixtureSounds } from './economyFixtures.ts';
import { bodyStrikeClass, withMeleeClasses } from './fixtures/bodyStrike.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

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
const bashAtDoor = (outcome: BashOutcome, { restoreAfterFirstBlow = false, seconds = TOTAL_SIM_SECONDS } = {}) => {
  // A wall along z = 0 whose only gap, x = 4 to x = 5, a door fills; the hum sounds beyond it.
  const entities = new BlockEntities(registry);
  entities.add({ type: 'bash_door', pos: [4, 1, 0], size: [2, 4, 1], facing: 'n' });
  const solid: SolidAt = (x, y, z) =>
    FLOOR(x, y, z) || (z === 0 && y >= 1 && y <= 4 && (x < 4 || x > 5)) || entities.isSolid(x, y, z);
  const home: Vec3 = [5, 1, 6];
  const hum = { key: 'fixture-plant', pos: [5, 1, -14] as Vec3, radiusMetres: 20 / SHAMBLER.agent!.hearing };
  // The arrival radius reaches from home to the hum, so the horde held at the door is always inside it.
  const hordeArrivalRadiusMetres = (home[2] - hum.pos[2]) * SCALE.blockSize;
  const type = { ...SHAMBLER, agent: { ...SHAMBLER.agent!, hordeArrivalRadiusMetres } };
  const sense = (): PlayerSense => ({
    pos: [1000, 1, 1000],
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
  const blowTimes: number[] = [];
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
      // Every member stays on the active tier, where bashing happens, though the player is far out of sense.
      activeActorRadiusMetres: 10_000,
      hurtPlayer: () => undefined,
      bashObstacle: () => {
        blows += 1;
        blowTimes.push(elapsed);
        return { outcome, shoved: false };
      },
      bashableAhead: (ahead) => entities.pieceTouching(ahead) !== undefined,
    });
  let system = createSystem();
  system.addHorde('bash-fixture', type, home, 1);
  const horde = () => system.snapshotState().hordes.find(({ id }) => id === 'bash-fixture')!;
  const framesPerBackground = Math.round(BACKGROUND_SIM_SECONDS * 60);
  let nowSimSeconds = 0;
  let leftSoundAt: number | undefined;
  let restored = false;
  for (let frame = 0; frame < seconds * 60; frame++) {
    elapsed = frame / 60;
    system.tick(1 / 60);
    if (restoreAfterFirstBlow && blows === 1 && !restored) {
      const snapshot = system.snapshotState();
      system = createSystem();
      system.restoreState(snapshot, (id) => (id === type.id ? type : registry.actors.get(id)));
      restored = true;
    }
    if (frame % framesPerBackground === 0) {
      nowSimSeconds += BACKGROUND_SIM_SECONDS;
      system.tickBackground(BACKGROUND_SIM_SECONDS, nowSimSeconds);
      if (leftSoundAt === undefined && blows > 0 && horde().mode !== 'noise') {
        leftSoundAt = nowSimSeconds;
        break;
      }
    }
  }
  const [[, member]] = [...system.store.entries()] as [[number, Actor]];
  const metres = Math.hypot(member!.body.pos[0] - hum.pos[0], member!.body.pos[2] - hum.pos[2]) * SCALE.blockSize;
  return { member: member!, metres, hordeArrivalRadiusMetres, blows, blowTimes, leftSoundAt, horde: horde() };
};

it('keeps a horde committed to a hum while a member damages the door that holds it from the source', () => {
  const { member, metres, hordeArrivalRadiusMetres, blows, leftSoundAt, horde } = bashAtDoor('damaged');

  // Held at the door inside the arrival radius past the resisted hold and several stall times: only harm keeps it.
  expect(member.body.pos[2]).toBeGreaterThan(0);
  expect(metres).toBeLessThanOrEqual(hordeArrivalRadiusMetres);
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
