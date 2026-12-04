import { createSession, IDLE } from '@skelly/engine/session';
import { makeScale, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistryWith } from './baseRegistry.ts';
import { fixtureStart } from './fixtures/debugStarts.ts';

const registry = baseRegistryWith([
  {
    source: 'reentry-fixture',
    data: {
      items: [{ id: 'reentry_token', name: 'Token', category: 'tool', workInProgress: false, weight: 1, size: [1, 1] }],
    },
  },
]);

/** Solid ground, and with `shaft`, solid rock everywhere but a one-cell-wide shaft around the spawn. */
const runtime = (shaft = false) =>
  createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world: new World(),
    isSolid: (x, y, z) => y === 0 || (shaft && (Math.abs(x) > 1 || Math.abs(z) > 1)),
    isOpaque: () => false,
    scale: makeScale(0.5),
    seed: 12,
    start: 43_200,
    spawn: [0, 1, 0],
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });

const baseline = fixtureStart([
  { id: 'token', item: 'reentry_token', destination: { kind: 'hand', role: 'dominant' } },
]);

/** A character dies in a shaft holding a lifted crate whose origin another crate has since filled. */
const crampedDeathWithLiftedPiece = () => {
  const session = runtime(true);
  const crate = registry.furniture.get('crate')!;
  const spec = { type: crate.id, size: crate.size, facing: 'n' as const };
  const piece = session.inventory.furnish({ ...spec, pos: [3, 1, 3] })!;
  session.entities.lift(piece);
  // One cell over, so its own origin differs while its footprint overlaps the lifted crate's.
  const filler = session.inventory.furnish({ ...spec, pos: [4, 1, 4] })!;
  session.sim.hurt(session.sim.body.health, 'fixture');
  session.frame(1);
  return { session, piece, filler };
};

describe('controlled character lifetime', () => {
  it('keeps world ticks running after death without advancing the dead personal systems', () => {
    const session = runtime();
    let worldTicks = 0;
    session.sim.scheduler.register({
      id: 'fixture-world',
      rate: 1,
      tick: () => {
        worldTicks += 1;
      },
    });
    session.sim.hurt(session.sim.body.health, 'fixture');
    const diedAt = session.sim.time;
    const needs = { ...session.sim.needs };
    const health = session.sim.body.snapshotState();
    session.frame(2);
    expect(worldTicks).toBeGreaterThan(0);
    expect(session.sim.time).toBeGreaterThan(diedAt);
    expect(session.sim.needs).toEqual(needs);
    expect(session.sim.body.snapshotState()).toEqual(health);
    session.dispose();
  });

  it('replaces personal owners twice while retaining shared owners and the UID high-water mark', () => {
    const session = runtime();
    const shared = {
      scheduler: session.sim.scheduler,
      actors: session.actors,
      spawner: session.spawner,
      factory: session.inventory.factory,
      piles: session.inventory.piles,
      entities: session.entities,
      vehicles: session.vehicles,
    };
    const token = session.inventory.create('reentry_token');
    expect(session.inventory.add(token, { kind: 'hand', side: 'right' })).toBe(true);
    const pileToken = session.inventory.create('reentry_token');
    expect(session.inventory.add(pileToken, { kind: 'pile', pos: [2, 1, 0] })).toBe(true);
    for (const handedness of ['left', 'right'] as const) {
      const previous = {
        character: session.character,
        body: session.body,
        health: session.sim.body,
        firearms: session.firearms,
        aim: session.aim,
        queue: session.queue,
        hands: session.inventory.hands,
      };
      const oldToken = Object.values(previous.hands)[0]!;
      expect(session.queue.enqueue(oldToken, { kind: 'pile', pos: [3, 1, 0] }).ok).toBe(true);
      session.sim.hurt(session.sim.body.health, 'fixture');
      session.frame(1);
      const { time } = session.sim;
      const nextUid = session.inventory.factory.next;
      session.replaceControlledCharacter({ handedness, spawn: [4, 1, 0], start: baseline });
      expect(session.sim.time).toBe(time);
      expect(session.sim.dead).toBeUndefined();
      expect(session.character).not.toBe(previous.character);
      expect(session.body).not.toBe(previous.body);
      expect(session.sim.body).not.toBe(previous.health);
      expect(session.firearms).not.toBe(previous.firearms);
      expect(session.aim).not.toBe(previous.aim);
      expect(session.queue).not.toBe(previous.queue);
      expect(previous.queue.busy).toBe(false);
      expect(Object.values(previous.hands)).toContain(oldToken);
      expect(session.inventory.hands[handedness]?.uid).toBeGreaterThanOrEqual(nextUid);
      expect(session.inventory.hands[handedness]).not.toBe(oldToken);
      expect(session.inventory.character).toBe(session.character);
      expect(session.character.handedness).toBe(handedness);
      session.frame(1);
      expect(session.inventory.itemByUid(pileToken.uid)).toBe(pileToken);
      expect(session.inventory.pileAt([3, 1, 0])).toBeUndefined();
    }
    const after = {
      scheduler: session.sim.scheduler,
      actors: session.actors,
      spawner: session.spawner,
      factory: session.inventory.factory,
      piles: session.inventory.piles,
      entities: session.entities,
      vehicles: session.vehicles,
    };
    for (const [owner, instance] of Object.entries(shared)) {
      expect(after[owner as keyof typeof shared], owner).toBe(instance);
    }
    session.dispose();
  });

  it('dies holding a lifted piece with no room beside and its origin filled', () => {
    const { session, piece, filler } = crampedDeathWithLiftedPiece();
    expect(session.entities.carrying()).toBe(piece);
    expect(session.entities.covered(piece.pos, piece.size)).toBe(true);
    expect(session.entities.at(...filler.pos)).toBe(filler);
    session.dispose();
  });

  // Where such a piece goes awaits BR's ruling; whatever it is, the next character must not inherit it.
  it.fails('keeps a piece with no room beside and its origin filled from passing to the next character', () => {
    const { session, piece } = crampedDeathWithLiftedPiece();
    session.replaceControlledCharacter({ handedness: 'right', spawn: [0, 1, 0], start: baseline });
    expect(session.entities.carrying()).toBeUndefined();
    expect(session.entities.byUid(piece.uid)).toBe(piece);
    session.dispose();
  });
});
