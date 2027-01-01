// Filling from a pool in a live session: the press, the held hand and the sight line, wired as play wires them.

import { type ActionRefusal, coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { ReplayControlSample } from '@skelly/engine/internal/game/inputReplay.ts';
import { claimed, type HandSide } from '@skelly/engine/inventory';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createCommandRouter, createSession, type Session } from '@skelly/engine/session';
import { CHUNK, Chunk, makeScale, World } from '@skelly/engine/world';
import { pourHint } from '@skelly/presentation/internal/ui/pourHint.ts';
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
      items: [
        flask,
        // Its whole step is over within one tick, as a vessel's last drop is.
        {
          ...flask,
          id: 'fixture_sip',
          name: 'Fixture sip flask',
          vessel: { ...flask.vessel, pour: { incrementMicrolitres: STEP, microlitresPerSimSecond: STEP * 1000 } },
        },
        { id: 'fixture_soaked', name: 'Fixture soaked stick', category: 'tool', size: [1, 1], weight: 1 },
      ],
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
  /** The movement keys, and a press of the dominant use that the next player tick reads. */
  const feet = { forward: 0 };
  let tapped = false;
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
    controls: {
      ...router.controls,
      yaw: () => look.yaw,
      pitch: () => look.pitch,
      intent: () => ({
        ...router.controls.intent(),
        forward: feet.forward,
        useDominant: tapped,
        useDominantHeld: held.right,
      }),
      consumeDominantUse: () => {
        tapped = false;
      },
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    refusal: (reason) => refusals.push(reason),
    onRead: () => undefined,
  });
  session.sim.paused = false;
  const hold = (side: HandSide, type = 'fixture_flask') => {
    const item = session.inventory.create(type);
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
  /** A dominant press the next tick samples; let go before that tick, its held key is not sampled with it. */
  const tap = (keepHolding = false) => {
    held.right = keepHolding;
    tapped = true;
  };
  const volume = (item: { liquidContents?: { kind: string; volumeMicrolitres?: number } | undefined }) =>
    item.liquidContents?.volumeMicrolitres ?? 0;
  /** The held-vessel hint as the prompt asks for it, and the reasons its lines say. */
  const hint = () => {
    const said: string[] = [];
    const line = pourHint(
      {
        inventory: session.inventory,
        text: claimed(registry.ui, 'interface')!.screenText.interaction,
        keys: { label: (id) => id },
        liquidOffer: router.offeredLiquid,
        refused: (reason) => said.push(reason),
      },
      undefined,
      () => undefined,
    );
    return { offered: line !== undefined, said };
  };
  return { session: session!, look, feet, hold, press, release, tap, advance, volume, hint, refusals, noUse };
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

  it('takes nothing on a press let go before the held keys are next read', () => {
    const game = play();
    const vessel = game.hold('right', 'fixture_sip');
    // Handling ticks every third player tick, so three presses a tick apart cover the tick they share.
    for (let phase = 0; phase < 3; phase += 1) {
      game.tap();
      game.advance(A_STEP_AND_A_BIT + 1 / 60);
    }
    expect(game.volume(vessel)).toBe(0);
    expect(game.session.queue.busy).toBe(false);
    // The same press of the same vessel fills when the key is still held.
    game.tap(true);
    game.advance(A_STEP_AND_A_BIT);
    expect(game.volume(vessel)).toBeGreaterThan(0);
  });

  /** The flattest look at the pool that still meets water within reach. */
  const farthestPitch = (game: Pick<ReturnType<typeof play>, 'look' | 'hint' | 'advance'>): number => {
    let near = AT_POOL.pitch;
    let far = 0;
    while (far - near > 1e-6) {
      game.look.pitch = (near + far) / 2;
      // The eye reads the look of the last player tick.
      game.advance(1 / 60);
      if (game.hint().offered) {
        near = game.look.pitch;
      } else {
        far = game.look.pitch;
      }
    }
    return near;
  };

  it('keeps filling from a surface at the limit of reach however the look turns, and ends on walking off', () => {
    const game = play();
    const vessel = game.hold('right');
    // The body settles before the limit is measured.
    game.advance(1);
    game.look.pitch = farthestPitch(game);
    game.advance(1 / 60);
    game.press('right');
    game.look.yaw = AWAY.yaw;
    game.look.pitch = 0.5;
    game.advance(A_STEP_AND_A_BIT * 2);
    expect(game.refusals).toEqual([]);
    const taken = game.volume(vessel);
    expect(taken).toBeGreaterThan(STEP);
    // Backing away from the shore.
    game.look.yaw = AT_POOL.yaw;
    game.feet.forward = -1;
    game.advance(A_STEP_AND_A_BIT);
    expect(game.refusals.join('\n')).toContain(coreMessage(registry, 'liquidUnreachable'));
    expect(game.session.queue.busy).toBe(false);
  });

  it('hints filling only while the press would start it', () => {
    const game = play();
    game.hold('right');
    game.hold('left');
    expect(game.hint()).toEqual({ offered: true, said: [] });
    game.press('right');
    expect(game.session.queue.busy).toBe(true);
    // The running hand says nothing of pouring or filling; its gauge is drawn elsewhere.
    // Busy hands: the other hand's press is refused, so neither key is offered.
    expect(game.hint().offered).toBe(false);
    game.press('left');
    expect(game.refusals).toHaveLength(1);
    game.release('right');
    game.release('left');
    game.advance(A_STEP_AND_A_BIT);
    game.look.yaw = AWAY.yaw;
    // The eye reads the look of the last player tick.
    game.advance(0.1);
    expect(game.hint().offered).toBe(false);
    game.press('right');
    expect(game.session.queue.busy).toBe(false);
  });

  it('says on the hint the same reason a refused press gives', () => {
    const game = play();
    game.hold('right');
    game.press('right');
    game.advance((CAPACITY / RATE) * 2);
    game.release('right');
    const { offered, said } = game.hint();
    expect(offered).toBe(true);
    game.press('right');
    expect(said).toEqual(game.refusals);
    expect(said).toHaveLength(1);
  });

  it('keeps what was filled through a save and forgets the unfinished step, and a recipe takes only its own volume', () => {
    const game = play();
    const vessel = game.hold('right');
    game.press('right');
    game.advance(A_STEP_AND_A_BIT);
    const taken = game.volume(vessel);
    const unfinished = game.session.queue.jobs[0]!;
    expect(unfinished.elapsed).toBeGreaterThan(0);
    expect(unfinished.elapsed).toBeLessThan(unfinished.duration);

    const snapshot = game.session.snapshot({ worldId: 'fill-world', characterId: 'fill-player' });
    // Saving leaves the running step to finish.
    game.advance(unfinished.duration - unfinished.elapsed + 0.1);
    expect(game.volume(vessel)).toBe(taken + STEP);

    const restored = play(snapshot);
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
