import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { decodeSave } from '@skelly/engine/save';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { coreMessage } from '@skelly/engine/text';
import { BlockEntities, type BlockEntity, makeScale, type SolidAt, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { buildFixtureRegistry, FIXTURE_BLOW_SOUND, fixtureMaterials, fixtureSounds } from './economyFixtures.ts';
import { bashStrikeFixture } from './fixtures/bodyStrike.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { capture, createRuntime, encodeFixture, formatVersion } from './snapshotTestSupport.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const MINIMUM = 5;
const BLOW = { strength: MINIMUM, kind: 'blunt' } as const;
/** A whole number of minimum blows, so the last of them brings the damage exactly to it. */
const DURABILITY = 4 * MINIMUM;
const BOARDING = { type: 'breach_boards', side: 'front' } as const;
const fixtureDoor = (id: string) => ({
  id,
  name: 'Fixture door',
  size: [2, 4, 1],
  color: '#777777',
  material: 'breach_fixture',
  breach: { minimumStrength: MINIMUM, durability: DURABILITY },
  door: { methods: {}, handlingSimSeconds: 0.5 },
});
const base = baseContentSources();
const { registry, issues } = buildFixtureRegistry([
  ...base,
  {
    source: 'breach-fixture',
    data: {
      furnitureMaterials: [{ ...fixtureMaterials()[0], id: 'breach_fixture' }],
      furniture: [fixtureDoor('breach_door')],
      boardings: [
        {
          id: BOARDING.type,
          name: 'Fixture boards',
          fits: 'door',
          color: '#808080',
          thicknessBlocks: 0.1,
          boards: [{ from: 0, height: 1 }],
        },
      ],
    },
  },
]);
const SHAMBLER = registry.actors.get('shambler')!;
const SCALE = makeScale(0.5);
const FLOOR: SolidAt = (_x, y) => y === 0;

/** A closed, locked fixture leaf in the doorway of a wall along z = 0, from x = 4 to x = 6, with boards if given. */
const doorway = (boarding?: typeof BOARDING) => {
  const entities = new BlockEntities(registry);
  const door = entities.add({
    type: 'breach_door',
    pos: [4, 1, 0],
    size: [2, 4, 1],
    facing: 'n',
    lock: { id: 'shed', locked: true },
    ...(boarding ? { boarding } : {}),
  })!;
  const solid: SolidAt = (x, y, z) =>
    FLOOR(x, y, z) || (z === 0 && y >= 1 && y <= 4 && (x < 4 || x > 5)) || entities.isSolid(x, y, z);
  return { entities, door, solid };
};
const blowsToBreak = (entities: BlockEntities, door: BlockEntity, strength: number): number => {
  for (let blows = 1; blows <= 1000; blows++) {
    if (entities.bash(door, { strength, kind: 'blunt' }) === 'broken') {
      return blows;
    }
  }
  throw new Error('The leaf never broke');
};

/** A shambler of `strength` chasing a player behind the closed leaf, with its bashes resolved on the leaf. */
const chaseThroughDoor = (strength: number, seconds: number) => {
  const { entities, door, solid } = doorway();
  const target: Vec3 = [5, 1, -3];
  const sense = (): PlayerSense => ({
    pos: target,
    facing: [0, 0, 1],
    movement: 'sprinting',
    lit: false,
    lightSeenFrom: 40,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
    stance: 'standing',
  });
  const bash = bashStrikeFixture(registry, { impulse: strength });
  const system = new ActorSystem({
    meleeClasses: bash.meleeClasses,
    damageKinds: bash.damageKinds,
    player: sense,
    isSolid: solid,
    isOpaque: solid,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
    blockSize: SCALE.blockSize,
    physics: physicsFor(SCALE),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    hurtPlayer: () => undefined,
    bashObstacle: (ahead, blow) => {
      const leaf = entities.pieceTouching(ahead);
      const outcome = leaf && entities.bash(leaf, blow);
      return outcome && { outcome, shoved: false };
    },
    bashableAhead: (ahead) => entities.pieceTouching(ahead) !== undefined,
  });
  const id = system.add(bash.bashing(SHAMBLER), [5, 1, 6], [0, 0, -1]);
  let reachedBehind = false;
  for (let frame = 0; frame < seconds * 60; frame++) {
    system.tick(1 / 60);
    reachedBehind ||= system.store.get(id)!.body.pos[2] < 0;
  }
  return { entities, door, reachedBehind };
};

it('builds the breach fixture without issues and rejects any piece, door or not, without a positive breach', () => {
  expect(issues).toEqual([]);
  const { breach, ...leaf } = fixtureDoor('breach_rejected');
  const { door: _door, ...plain } = leaf;
  // The fixture builder fills a missing breach, so this goes straight to content validation.
  const rejected = (piece: Record<string, unknown>) =>
    buildRegistry([
      {
        source: 'breach-rejected',
        data: {
          furnitureMaterials: [
            {
              id: 'breach_fixture',
              blowSounds: { noDamage: FIXTURE_BLOW_SOUND, damage: FIXTURE_BLOW_SOUND },
              // This registry admits no damage kinds, so the material answers none.
              resistance: {},
              drops: { default: FIXTURE_BLOW_SOUND },
              methods: [],
            },
          ],
          sounds: fixtureSounds(),
          furniture: [piece],
        },
      },
    ]).issues.map(({ path }) => path);
  expect(rejected({ ...leaf, breach })).toEqual([]);
  expect(rejected(leaf)).toEqual(['furniture[0].breach']);
  expect(rejected(plain)).toEqual(['furniture[0].breach']);
  expect(rejected({ ...plain, breach: { ...breach, minimumStrength: 0 } })).toEqual([
    'furniture[0].breach.minimumStrength',
  ]);
});

it('never damages a leaf with blows below its minimum strength, however many land', () => {
  const { entities, door, solid } = doorway();
  for (let blow = 0; blow < 1000; blow++) {
    expect(entities.bash(door, { strength: MINIMUM * 0.99, kind: 'blunt' })).toBe('resisted');
  }
  expect(door.damage).toBeUndefined();
  expect(door.open).toBe(false);
  expect(solid(4, 1, 0)).toBe(true);
});

it('breaks the leaf open with its lock gone on the blow that brings its damage to the durability, not one before', () => {
  const { entities, door } = doorway();
  for (let blow = 1; blow < DURABILITY / MINIMUM; blow++) {
    expect(entities.bash(door, BLOW)).toBe('damaged');
  }
  expect(door.damage).toBe(DURABILITY - MINIMUM);
  expect(entities.conditionOf(door)).toBeGreaterThan(0);
  expect(entities.bash(door, BLOW)).toBe('broken');
  expect(door).toMatchObject({ broken: true, open: true, damage: undefined, lock: undefined });
  expect(entities.conditionOf(door)).toBe(0);
  expect(entities.doorRefusal(door, 'close', [])).toBe("It's broken");
  expect(entities.bash(door, BLOW)).toBeUndefined();
});

const throughSaveFile = async (entities: BlockEntities): Promise<BlockEntities> => {
  const captured = capture(createRuntime());
  const snapshot = {
    ...captured,
    character: {
      ...captured.character,
      inventory: { ...captured.character.inventory, entities: entities.snapshotState() },
    },
  };
  const decoded = await decodeSave(await encodeFixture(snapshot), {
    contentLookup: () => true,
    version: formatVersion,
  });
  return BlockEntities.restoreState(registry, decoded.snapshot.character.inventory.entities);
};

it('keeps repaired partial and broken damage through a save file and load of the block entities', async () => {
  const { entities, door } = doorway();
  entities.bash(door, BLOW);
  expect(entities.repair(door, MINIMUM / 2, 1)).toBe(true);
  const repairedCondition = entities.conditionOf(door);
  const restored = await throughSaveFile(entities);
  const reloaded = restored.byUid(door.uid)!;
  expect(reloaded.damage).toBe(MINIMUM / 2);
  expect(restored.conditionOf(reloaded)).toBe(repairedCondition);
  expect(blowsToBreak(restored, reloaded, MINIMUM)).toBe(blowsToBreak(entities, door, MINIMUM));
  const broken = await throughSaveFile(restored);
  expect(broken.byUid(door.uid)).toMatchObject({ broken: true, open: true });
  expect(broken.isSolid(4, 1, 0)).toBe(false);
});

it('holds a bashing shambler below the minimum behind the intact leaf and lets a strong one through the broken leaf', () => {
  const weak = chaseThroughDoor(MINIMUM * 0.99, 60);
  expect(weak.door.damage).toBeUndefined();
  expect(weak.door.open).toBe(false);
  expect(weak.reachedBehind).toBe(false);
  const strong = chaseThroughDoor(MINIMUM, 60);
  expect(strong.door.broken).toBe(true);
  expect(strong.reachedBehind).toBe(true);
});

it('keeps a damaged boarded leaf shut from both faces through a save file until blows break it open', async () => {
  const boarded = doorway(BOARDING);
  boarded.entities.breakLock(boarded.door);
  boarded.entities.bash(boarded.door, BLOW);
  const entities = await throughSaveFile(boarded.entities);
  const door = entities.byUid(boarded.door.uid)!;
  expect(door).toMatchObject({ boarding: BOARDING, damage: MINIMUM, open: false });
  const front: Vec3 = [5, 1, -2];
  const back: Vec3 = [5, 1, 3];
  const boardedUp = coreMessage(registry, 'boardedUp');
  expect([entities.doorRefusal(door, 'open', [], front), entities.doorRefusal(door, 'open', [], back)]).toEqual([
    boardedUp,
    boardedUp,
  ]);
  expect(blowsToBreak(entities, door, MINIMUM)).toBe(DURABILITY / MINIMUM - 1);
  expect(door).toMatchObject({ broken: true, open: true });
  expect(entities.isSolid(4, 1, 0)).toBe(false);
});
