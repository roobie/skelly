// Filling from a pool in a live session: the press, the held hand and the sight line, wired as play wires them.

import { type ActionRefusal, coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { ReplayControlSample } from '@skelly/engine/internal/game/inputReplay.ts';
import type { HandSide } from '@skelly/engine/inventory';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createCommandRouter, createSession, type Session } from '@skelly/engine/session';
import { CHUNK, Chunk, makeScale, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { medium, withBlocks } from './liquidSourceBlockFixture.ts';

const STEP = 2;
const RATE = 2;
const CAPACITY = 20;
/** What the recipe takes of the liquid, less than a finished step. */
const SOAK = 1;

const flask = {
  id: 'fixture_flask',
  name: 'Fixture flask',
  category: 'tool',
  size: [1, 1],
  weight: 10,
  vessel: {
    capacityMicrolitres: CAPACITY,
    accepts: ['fixture_brew'],
    initialContents: { kind: 'empty' },
    pour: { incrementMicrolitres: STEP, microlitresPerSimSecond: RATE },
  },
};
const screen = {
  id: 'fixture_screen',
  name: 'Fixture screen',
  size: [1, 1, 1],
  color: '#888888',
  breach: { minimumStrength: 1, durability: 1 },
  ruin: { debris: [] },
};

const media = withBlocks([medium('fixture_pool', { collectsLiquid: 'fixture_brew' })]);
const content = buildFixtureRegistry([
  ...baseContentSources(),
  {
    source: 'terrain-fill-fixture',
    data: {
      liquids: [{ id: 'fixture_brew', name: 'Fixture brew', densityGramsPerMillilitre: 1 }],
      items: [flask, { id: 'fixture_soaked', name: 'Fixture soaked stick', category: 'tool', size: [1, 1], weight: 1 }],
      furniture: [screen],
      recipes: [
        {
          id: 'fixture_soak',
          category: 'materials',
          tags: ['wood'],
          searchTerms: ['soak'],
          result: { item: 'fixture_soaked', count: 1 },
          timeGameMinutes: 1,
          skillUnlock: { skill: 'crafting', level: 0 },
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ liquid: 'fixture_brew', volumeMicrolitres: SOAK }], [{ item: 'stick', count: 1 }]],
        },
      ],
    },
  },
]);
const issues = [...media.issues, ...content.issues];
if (issues.length > 0) {
  throw new Error(JSON.stringify(issues));
}
const { registry } = content;
const POOL = registry.blocks.length;
registry.blockIds.set('fixture_pool', POOL);
registry.blocks.push(media.registry.blocks.find((block) => block.id === 'fixture_pool')!);

const PLANKS = registry.blockIds.get('planks')!;
/** The pool stands on the floor from this column on, so its surface is below the eye and ahead of it. */
const SHORE = 4;
const SPAWN: [number, number, number] = [2.5, 1, 2.5];
/** Faces the pool, and the floor behind. */
const AT_POOL = { yaw: -Math.PI / 2, pitch: -0.9 };
const AWAY = { yaw: Math.PI / 2, pitch: -0.9 };
/** A cell the look at the pool passes through. */
const IN_THE_WAY: [number, number, number] = [3, 3, 2];

const shoreWorld = () => {
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < CHUNK; x += 1) {
    for (let z = 0; z < CHUNK; z += 1) {
      chunk.set(x, 0, z, PLANKS);
      if (x >= SHORE) {
        chunk.set(x, 1, z, POOL);
      }
    }
  }
  world.addChunk(chunk);
  return world;
};

const play = (restore?: Readonly<SaveSnapshot>) => {
  const solid = (_x: number, y: number) => y === 0;
  const held = { right: false, left: false };
  const refusals: ActionRefusal[] = [];
  const noUse: string[] = [];
  let session: Session;
  const router = createCommandRouter(
    routerPorts({
      registry,
      session: () => session,
      inventory: () => session.inventory,
      sim: () => session.sim,
      scale: { blockSize: 0.5, minCy: 0 },
      pick: { worldSeed: 17, isSolid: (x, y, z) => session.terrainRayCells(x, y, z), isOpaque: solid },
      replaySample: () => ({ intent: { useDominantHeld: held.right, useOffHeld: held.left } }) as ReplayControlSample,
      presentation: {
        ...routerPorts({}).presentation,
        refusal: (reason) => refusals.push(reason),
        noPrimaryAction: (item) => noUse.push(item.type),
      },
    }),
  );
  const look = { ...AT_POOL };
  session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    ...(restore ? { restore } : {}),
    world: shoreWorld(),
    isSolid: solid,
    isOpaque: solid,
    scale: makeScale(0.5),
    seed: 17,
    start: 43_200,
    spawn: SPAWN,
    ready: () => true,
    controls: { ...router.controls, yaw: () => look.yaw, pitch: () => look.pitch },
    audio: { play: () => undefined },
    notice: () => undefined,
    refusal: (reason) => refusals.push(reason),
    onRead: () => undefined,
  });
  session.sim.paused = false;
  const hold = (side: HandSide) => {
    const item = session.inventory.create('fixture_flask');
    if (!session.inventory.add(item, { kind: 'hand', side })) {
      throw new Error('Could not hold the flask');
    }
    return item;
  };
  const advance = (seconds: number) => {
    for (let frame = 0; frame < Math.round(seconds * 60); frame += 1) {
      session.frame(1 / 60);
    }
  };
  /** Presses and keeps holding a hand's use. */
  const press = (side: HandSide) => {
    held[side] = true;
    const use = side === 'right' ? router.controls.useDominant : router.controls.useOff;
    use!.call(router.controls);
  };
  const release = (side: HandSide) => {
    held[side] = false;
  };
  const volume = (item: { liquidContents?: { kind: string; volumeMicrolitres?: number } | undefined }) =>
    item.liquidContents?.volumeMicrolitres ?? 0;
  return { session: session!, look, hold, press, release, advance, volume, refusals, noUse };
};

/** Long enough for one step and part of the next. */
const A_STEP_AND_A_BIT = (STEP / RATE) * 1.5;

describe('filling from a pool in play', () => {
  it('goes on while the use is held, looking away or not, and keeps the finished steps when let go', () => {
    const game = play();
    const vessel = game.hold('right');
    game.press('right');
    game.look.yaw = AWAY.yaw;
    game.advance(A_STEP_AND_A_BIT * 2);
    const taken = game.volume(vessel);
    expect(taken).toBeGreaterThan(STEP);
    game.release('right');
    game.advance(A_STEP_AND_A_BIT);
    expect(game.volume(vessel)).toBe(taken);
    expect(game.session.queue.busy).toBe(false);
    expect(game.refusals).toEqual([]);
  });

  it('fills the off hand by the off hand use', () => {
    const game = play();
    const vessel = game.hold('left');
    game.press('left');
    game.advance(A_STEP_AND_A_BIT);
    expect(game.volume(vessel)).toBe(STEP);
  });

  it('starts nothing when the look meets no water, and leaves the press to the ordinary use', () => {
    const game = play();
    game.hold('right');
    game.look.yaw = AWAY.yaw;
    game.press('right');
    expect(game.session.queue.busy).toBe(false);
    expect(game.noUse).toEqual(['fixture_flask']);
  });

  it('takes no water through a piece of furniture', () => {
    const game = play();
    game.hold('right');
    game.session.inventory.furnish({ type: 'fixture_screen', pos: IN_THE_WAY, size: [1, 1, 1], facing: 'n' });
    game.press('right');
    expect(game.session.queue.busy).toBe(false);
  });

  it('ends a fill that a piece comes to stand in front of, keeping the finished steps', () => {
    const game = play();
    const vessel = game.hold('right');
    game.press('right');
    game.advance(A_STEP_AND_A_BIT);
    game.session.inventory.furnish({ type: 'fixture_screen', pos: IN_THE_WAY, size: [1, 1, 1], facing: 'n' });
    game.advance(A_STEP_AND_A_BIT);
    expect(game.volume(vessel)).toBe(STEP);
    expect(game.session.queue.busy).toBe(false);
    expect(game.refusals.join('\n')).toContain(coreMessage(registry, 'liquidUnreachable'));
  });

  it('says why a full vessel takes no more, without falling through to another use of the press', () => {
    const game = play();
    const vessel = game.hold('right');
    game.press('right');
    game.advance((CAPACITY / RATE) * 2);
    game.release('right');
    expect(game.volume(vessel)).toBe(CAPACITY);
    game.press('right');
    expect(game.refusals).toEqual([coreMessage(registry, 'liquidReceiverFull')]);
    expect(game.noUse).toEqual([]);
    expect(game.volume(vessel)).toBe(CAPACITY);
  });

  it('answers the hint as it answers the press', () => {
    const game = play();
    game.hold('right');
    const decision = game.session.pours.handLiquid('right', undefined);
    expect(decision).toMatchObject({ kind: 'fill', refusal: undefined });
    game.look.yaw = AWAY.yaw;
    expect(game.session.pours.handLiquid('right', undefined)).toBeUndefined();
  });

  it('keeps what was filled through a save and forgets the unfinished step, and a recipe takes only its own volume', () => {
    const game = play();
    const vessel = game.hold('right');
    game.press('right');
    game.advance(A_STEP_AND_A_BIT * 2);
    const taken = game.volume(vessel);
    expect(game.session.queue.busy).toBe(true);

    const restored = play(game.session.snapshot({ worldId: 'fill-world', characterId: 'fill-player' }));
    const kept = restored.session.inventory.hands.right!;
    expect(kept.uid).toBe(vessel.uid);
    expect(restored.volume(kept)).toBe(taken);
    expect(restored.session.queue.busy).toBe(false);
    restored.advance(A_STEP_AND_A_BIT);
    expect(restored.volume(kept)).toBe(taken);

    const stock = restored.session.inventory.create('stick');
    expect(restored.session.inventory.add(stock, { kind: 'pile', pos: [2, 1, 2] })).toBe(true);
    // Work needs the hands.
    expect(restored.session.inventory.move(kept, { kind: 'pile', pos: [2, 1, 2] }).ok).toBe(true);
    expect(restored.session.crafting.start('fixture_soak')).toBeUndefined();
    restored.advance(30);
    expect([...restored.session.inventory.items()].map(({ item }) => item.type)).toContain('fixture_soaked');
    expect(restored.volume(kept)).toBe(taken - SOAK);
  });

  it('refuses a fresh press while handling is busy', () => {
    const game = play();
    game.hold('right');
    game.hold('left');
    game.press('right');
    game.press('left');
    expect(game.refusals).toHaveLength(1);
    expect(game.session.queue.jobs).toHaveLength(1);
  });
});
