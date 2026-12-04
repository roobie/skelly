import type { FurnitureDef, Registry } from '@skelly/engine/content';
import { createSession, IDLE } from '@skelly/engine/session';
import { makeScale, placementCells, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistryWith } from './baseRegistry.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { fixtureStart } from './fixtures/debugStarts.ts';

const base = baseRegistryWith([
  {
    source: 'reentry-fixture',
    data: {
      items: [{ id: 'reentry_token', name: 'Token', category: 'tool', workInProgress: false, weight: 1, size: [1, 1] }],
    },
  },
]);
/** Light pieces as tall as the closet, so nothing can stand on one there. */
const CLOSET_HEIGHT = 4;
const LONG_PIECE = 'reentry_long_piece';
const NOOK_PIECE = 'reentry_nook_piece';
const closetPiece = (id: string, size: Vec3): [string, FurnitureDef] => [
  id,
  {
    ...base.furniture.get('crate')!,
    id,
    size,
    shape: [{ position: [0, 0, 0], size }],
    solidFill: 0.1,
    massKg: base.inventory.get(fixtureIds.player)!.furnitureMove.lift.averageKg / 2,
  },
];
const registry: Registry = {
  ...base,
  furniture: new Map([
    ...base.furniture,
    closetPiece(LONG_PIECE, [2, CLOSET_HEIGHT, 1]),
    closetPiece(NOOK_PIECE, [1, CLOSET_HEIGHT, 1]),
  ]),
};

const controls = {
  active: () => true,
  intent: () => IDLE,
  yaw: () => 0,
  pitch: () => 0,
  walking: () => false,
  descending: () => false,
};

const runtime = () =>
  createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world: new World(),
    isSolid: (_x, y) => y === 0,
    isOpaque: () => false,
    scale: makeScale(0.5),
    seed: 12,
    start: 43_200,
    spawn: [0, 1, 0],
    ready: () => true,
    controls,
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });

const baseline = fixtureStart([
  { id: 'token', item: 'reentry_token', destination: { kind: 'hand', role: 'dominant' } },
]);

/**
 * A stone closet as tall as its pieces: the character's cell, the long piece's two cells beside it along x, and a nook
 * off the long piece's first cell along z, which the nook piece fills.
 */
const STAND: Vec3 = [3, 1, 3];
const ORIGIN: Vec3 = [4, 1, 3];
const NOOK: Vec3 = [4, 1, 4];
const ROOM_COLUMNS = [STAND, ORIGIN, [5, 1, 3], NOOK];
/** Every cell a piece could be set down on near the character, at the character's feet. */
const NEARBY: Vec3[] = [-2, -1, 0, 1, 2].flatMap((dx) =>
  [-2, -1, 0, 1, 2].map((dz): Vec3 => [STAND[0] + dx, STAND[1], STAND[2] + dz]),
);

/** Open ground around the closet, so the only room for the piece lies outside it. */
const YARD = 24;
const solidAt = (world: World) => (x: number, y: number, z: number) =>
  registry.blocks[world.getBlock(x, y, z)]?.solid === true;

/**
 * A character lifts the closet's long piece, which holds a token, and turns it, so standing at its origin it would
 * reach into the nook piece; the closet, a stone block standing in an open yard, has no room for it turned, and the
 * character dies holding it. With the yard unloaded, no spot outside the closet is ready either.
 */
const crampedDeathWithLiftedPiece = ({ yardLoaded = true } = {}) => {
  const world = new World();
  const stone = registry.blockIds.get('stone')!;
  for (let x = -YARD; x <= 7 + YARD; x++) {
    for (let z = -YARD; z <= 7 + YARD; z++) {
      world.setBlock(x, 0, z, stone);
    }
  }
  const room = (x: number, y: number, z: number) =>
    y >= 1 && y <= CLOSET_HEIGHT && ROOM_COLUMNS.some(([cx, , cz]) => cx === x && cz === z);
  for (let x = 0; x <= 7; x++) {
    for (let y = 1; y <= CLOSET_HEIGHT + 1; y++) {
      for (let z = 0; z <= 7; z++) {
        if (!room(x, y, z)) {
          world.setBlock(x, y, z, stone);
        }
      }
    }
  }
  const solid = solidAt(world);
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    isSolid: solid,
    isOpaque: solid,
    scale: makeScale(0.5),
    seed: 12,
    start: 43_200,
    spawn: [STAND[0] + 0.5, STAND[1], STAND[2] + 0.5],
    ready: (x, z) => yardLoaded || (x >= 0 && x <= 7 && z >= 0 && z <= 7),
    controls,
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const furnish = (type: string, pos: Vec3, contents: { type: string; count: number; condition: number }[] = []) =>
    session.inventory.furnish({ type, pos: [...pos], size: registry.furniture.get(type)!.size, facing: 'n' }, contents);
  const nook = furnish(NOOK_PIECE, NOOK);
  const piece = furnish(LONG_PIECE, ORIGIN, [{ type: 'reentry_token', count: 1, condition: 1 }]);
  const held = piece?.pockets?.flat().map(({ item }) => item) ?? [];
  const lifted = piece && session.liftFurniture(piece.uid);
  const turned = session.turnFurniture();
  // Each refusal leaves the piece carried; a placement that succeeds instead fails the preconditions.
  const originRefusal = session.placeFurniture(ORIGIN);
  const nearbyRefusals = NEARBY.map((cell) => session.placeFurniture(cell));
  session.sim.hurt(session.sim.body.health, 'fixture');
  session.frame(1);
  return { session, world, piece, held, nook, lifted, turned, originRefusal, nearbyRefusals };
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
      deadBodies: session.inventory.deadBodies,
      entities: session.entities,
      vehicles: session.vehicles,
    };
    const bodyDef = [...registry.furniture.values()].find((def) => def.corpse)!;
    const bodyOrigin: Vec3 = [6, 1, 0];
    session.inventory.furnish(
      { type: bodyDef.id, pos: bodyOrigin, size: bodyDef.size, facing: 'n' },
      [{ type: 'reentry_token', count: 1, condition: 1 }],
      [],
      1,
    );
    const savedBody = session.inventory.authoredBodyAt(bodyOrigin)!;
    const bodyToken = [...session.inventory.items()].find(({ item }) => item.type === 'reentry_token')!.item;
    expect(savedBody).toBeDefined();
    expect(bodyToken).toBeDefined();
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
      expect(session.inventory.deadBodies.get(savedBody.id)).toBe(savedBody);
      expect(session.inventory.itemByUid(bodyToken.uid)).toBe(bodyToken);
      expect(session.inventory.pileAt([3, 1, 0])).toBeUndefined();
    }
    const after = {
      scheduler: session.sim.scheduler,
      actors: session.actors,
      spawner: session.spawner,
      factory: session.inventory.factory,
      piles: session.inventory.piles,
      deadBodies: session.inventory.deadBodies,
      entities: session.entities,
      vehicles: session.vehicles,
    };
    for (const [owner, instance] of Object.entries(shared)) {
      expect(after[owner as keyof typeof shared], owner).toBe(instance);
    }
    session.dispose();
  });

  it('dies holding a lifted piece that fits neither beside nor back at its origin', () => {
    const { session, piece, held, nook, lifted, turned, originRefusal, nearbyRefusals } = crampedDeathWithLiftedPiece();
    try {
      expect(piece).toBeDefined();
      expect(held).not.toHaveLength(0);
      expect(nook).toBeDefined();
      expect(lifted).toBeUndefined();
      expect(turned).toBeUndefined();
      expect(originRefusal).toBeTypeOf('string');
      expect(nearbyRefusals.every((refusal) => typeof refusal === 'string')).toBe(true);
      expect(session.sim.dead).toBeDefined();
      expect(session.entities.carrying()).toBe(piece);
      expect(session.entities.covered(piece!.pos, piece!.size)).toBe(true);
    } finally {
      session.dispose();
    }
  });

  it('stands a piece that fits neither beside nor back at its origin on a free spot in the world', () => {
    const { session, world, piece } = crampedDeathWithLiftedPiece();
    try {
      session.replaceControlledCharacter({
        handedness: 'right',
        spawn: [STAND[0] + 0.5, 1, STAND[2] + 0.5],
        start: baseline,
      });
      const solid = solidAt(world);
      const cells = [...placementCells(piece!)];
      expect(session.entities.carrying()).toBeUndefined();
      expect(session.entities.byUid(piece!.uid)).toBe(piece);
      expect(cells.every(([x, y, z]) => !solid(x, y, z) && session.entities.filling(x, y, z) === piece)).toBe(true);
      const [, standsAt] = piece!.pos;
      const supported = ([x, y, z]: Vec3) => solid(x, y - 1, z) || session.entities.filling(x, y - 1, z) !== undefined;
      expect(cells.some((cell) => cell[1] === standsAt && supported(cell))).toBe(true);
    } finally {
      session.dispose();
    }
  });

  it('deletes a piece the outward search finds no room for, with what it holds', () => {
    const { session, piece, held } = crampedDeathWithLiftedPiece({ yardLoaded: false });
    try {
      expect(session.entities.carrying()).toBe(piece);
      expect(held).not.toHaveLength(0);
      expect(held.every((item) => session.inventory.itemByUid(item.uid) === item)).toBe(true);
      session.replaceControlledCharacter({
        handedness: 'right',
        spawn: [STAND[0] + 0.5, 1, STAND[2] + 0.5],
        start: baseline,
      });
      expect(session.entities.carrying()).toBeUndefined();
      expect(session.entities.byUid(piece!.uid)).toBeUndefined();
      expect(held.filter((item) => session.inventory.itemByUid(item.uid) !== undefined)).toEqual([]);
    } finally {
      session.dispose();
    }
  });
});
