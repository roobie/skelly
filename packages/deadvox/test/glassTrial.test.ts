import type { ActorDef } from '@skelly/engine/content';
import { decodeSave } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { makeScale, World } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const base = baseRegistry();
const original = base.actors.get('shambler')!;
const listener: ActorDef = {
  ...original,
  agent: {
    ...original.agent!,
    hearingModel: { ...original.agent!.hearingModel, chainChance: 0, loudNoiseRadiusMetres: 1 },
  },
};
const tuning = base.body.get('player')!;
const registry = {
  ...base,
  actors: new Map(base.actors).set(listener.id, listener),
  body: new Map(base.body).set(tuning.id, { ...tuning, sharpGround: { ...tuning.sharpGround, chance: 0 } }),
};
const ground = (_x: number, y: number) => y === 0;
const glass = [...registry.items.values()].find((item) => item.groundHazard === 'sharp')!;
const trial = (restore?: Parameters<typeof createSession>[0]['restore'], cuts = false) => {
  const content = cuts
    ? {
        ...registry,
        body: new Map(registry.body).set(tuning.id, { ...tuning, sharpGround: { ...tuning.sharpGround, chance: 1 } }),
      }
    : registry;
  const events: string[] = [];
  const session = createSession({
    registry: content,
    actorFigureFiles: stackActorFigureFiles(content),
    world: new World(),
    isSolid: ground,
    isOpaque: ground,
    scale: makeScale(0.5),
    seed: 4,
    start: 43_200,
    spawn: [0.5, 1.05, 160.5],
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: {
      play: (emission) => {
        events.push(emission.event);
        return false;
      },
    },
    notice: () => undefined,
    onRead: () => undefined,
    ...(restore ? { restore } : {}),
  });
  session.sim.paused = false;
  const advance = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      session.frame(1 / 60);
    }
  };
  return { session, advance, events };
};

it('cuts both landing bodies through the session without repeating contacts on standing reload', () => {
  const { session, advance, events } = trial(undefined, true);
  const { sim, actors, inventory } = session;
  for (const z of [0, 160]) {
    expect(inventory.add(inventory.create(glass.id), { kind: 'pile', pos: [0, 1, z] })).toBe(true);
  }
  const id = actors.add(listener, [0.5, 1.05, 0.5]);
  const legs = () => {
    const { leftLeg, rightLeg } = actors.store.get(id)!.regions;
    return leftLeg! + rightLeg!;
  };
  const initial = [sim.body.health, legs()];
  advance(36);
  expect(sim.body.health).toBeLessThan(initial[0]!);
  expect(legs()).toBeLessThan(initial[1]!);
  expect(events.filter((event) => event === tuning.sharpGround.crunch)).toHaveLength(2);
  const resumed = trial(session.snapshot({ worldId: 'glass-world', characterId: 'glass-walker' }), true);
  resumed.advance(36);
  expect(resumed.events).not.toContain(tuning.sharpGround.crunch);
});

it('saves pending crunches alongside an ordinary voice until background listeners and a horde hear them once', async () => {
  const { session, advance } = trial();
  const { actors, inventory } = session;
  const watcher = actors.add(listener, [10, 1, 0]);
  actors.addHorde('listeners', listener, [-12, 1, 0], 2);
  for (const x of [0, 3]) {
    expect(inventory.add(inventory.create(glass.id), { kind: 'pile', pos: [x, 1, 0] })).toBe(true);
    actors.add(listener, [x + 0.5, 1.05, 0.5]);
  }
  const ordinary = [...registry.sounds.values()].find(
    (sound) => sound.noise.enabled && sound.id !== tuning.sharpGround.crunch,
  )!;
  session.playPlayerSound(ordinary.id);
  for (let i = 0; i < 35 && session.playerAudio.glassPulses.length === 0; i++) {
    advance(1);
  }
  expect(session.playerAudio.glassPulses.length).toBeGreaterThan(0);
  expect(session.playerAudio.vocalNoise).toBeDefined();
  const snapshot = session.snapshot({ worldId: 'glass-world', characterId: 'glass-walker' });
  const saved = await decodeSave(await encodeFixture(snapshot), {
    version: formatVersion,
    contentLookup: (...query) => contentLookup(registry, ...query),
  });
  const resumed = trial(saved.snapshot);
  advance(60);
  resumed.advance(60);
  const heard = actors.store.get(watcher)!.agent!.glass;
  expect(heard.places.length).toBeGreaterThan(0);
  expect(resumed.session.actors.store.get(watcher)!.agent!.glass).toEqual(heard);
  const group = actors.snapshotState().hordes[0]!;
  expect(group.glass.places.length).toBeGreaterThan(0);
  expect(resumed.session.actors.snapshotState().hordes[0]).toEqual(group);
});

it('a released group crossing loose shards recruits a background listener even when playback rejects the crunch, unlike a clear route', () => {
  const cross = (sharp: boolean) => {
    const { session, advance, events } = trial();
    const { actors, inventory } = session;
    if (sharp) {
      for (let z = -4; z <= 4; z++) {
        expect(inventory.add(inventory.create(glass.id), { kind: 'pile', pos: [0, 1, z] })).toBe(true);
      }
    }
    actors.releaseHorde('crossers', listener, { center: [-8, 1, 0], target: [10, 1, 0], count: 2 });
    const id = actors.add(listener, [4, 1, -20]);
    const watcher = actors.store.get(id)!;
    let investigated = false;
    for (let half = 0; half < 20; half++) {
      advance(30);
      if (!sharp) {
        expect(['idle', 'stroll']).toContain(watcher.agent!.mode);
        expect(watcher.agent!.lastPerceived).toBeUndefined();
      }
      if (watcher.agent!.mode === 'investigate' && watcher.agent!.glass.interest?.group === 'crossers') {
        investigated = true;
      }
    }
    expect(watcher.tier).toBe('background');
    expect(events.includes(tuning.sharpGround.crunch)).toBe(sharp);
    return investigated;
  };
  expect(cross(false)).toBe(false);
  expect(cross(true)).toBe(true);
});

it('a real release with ordinary chaining recruits a second group and settles after the rush', () => {
  const { session, advance } = trial();
  const { actors, inventory } = session;
  const z = 96;
  for (let dz = -5; dz < 5; dz++) {
    for (const x of [-1, 0]) {
      expect(inventory.add(inventory.create(glass.id), { kind: 'pile', pos: [x, 1, z + dz] })).toBe(true);
    }
  }
  actors.releaseHorde('crossers', original, { center: [-16, 1, z], target: [16, 1, z], count: 3 });
  actors.addHorde('listeners', original, [8, 1, z - 20], 2);
  const reader = session.sim.events.reader();
  let recruited = false;
  let crunches = 0;
  let calm = 0;
  for (let second = 0; second < 60; second++) {
    advance(60);
    const group = actors.snapshotState().hordes.find((h) => h.id === 'listeners')!;
    const traffic = reader.read().filter((e) => e.kind === 'noise' && e.event === tuning.sharpGround.crunch).length;
    crunches += traffic;
    if (group.mode === 'noise' && group.glass.interest?.group === 'crossers') {
      recruited = true;
    }
    calm = recruited && group.mode === 'stray' && traffic === 0 ? calm + 1 : 0;
    if (calm >= 10) {
      break;
    }
  }
  expect(crunches).toBeGreaterThan(1);
  expect(recruited).toBe(true);
  expect(calm).toBeGreaterThanOrEqual(10);
});
