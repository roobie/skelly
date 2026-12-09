// The research campus's holding pen keeps its amalgam a fight only for a player who shoots it: from every place a
// player can stand outside its stand-off rail, the caged amalgam sees the player but cannot start its strike, and a
// shot over the rail still reaches it. The rail's reason is in
// `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-research-campus.libsonnet`, `holdingPen`.
import { compileTemplate } from '@skelly/engine/internal/core/templates.ts';
import {
  BLOCK_SIZE,
  BlockEntities,
  makeScale,
  type SolidAt,
  type Vec3,
  World,
  worldMeleeBlocker,
  worldOpaque,
  worldSolid,
} from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { PLAYER, physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const TEMPLATE = 'campus_holding_pen';
/** Open ground round the template, so the cells just outside its rail are ground a player stands on. */
const MARGIN = 4;
const TICK = 1 / 60;
/** Sim seconds for the amalgam to notice the player and press against its cage toward them. */
const WATCH_SIM_SECONDS = 20;

const { registry } = startupContent();
const amalgam = registry.actors.get('amalgam')!;

/** The holding pen stamped on open ground, its layer 0 on the ground course. */
const stampedPen = () => {
  const template = compileTemplate(registry, registry.templates.get(TEMPLATE)!);
  const [sx, sy, sz] = template.size;
  const world = new World();
  const ground = registry.blockIds.get('stone')!;
  for (let z = -MARGIN; z < sz + MARGIN; z++) {
    for (let x = -MARGIN; x < sx + MARGIN; x++) {
      world.setBlock(x, 0, z, ground);
    }
  }
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const block = template.blocks[x + sx * (z + sz * y)]!;
        if (block !== 0) {
          world.setBlock(x, y, z, block);
        }
      }
    }
  }
  const marker = template.spawns.find((placed) => placed.actor === amalgam.id);
  if (!marker) {
    throw new Error(`${TEMPLATE} marks no ${amalgam.id}`);
  }
  const spawn: Vec3 = [marker.pos[0] + 0.5, marker.pos[1], marker.pos[2] + 0.5];
  return { world, size: template.size, spawn };
};

/**
 * Every cell a player stands in, walking from the open ground's corner: a floor under it, air through a body's
 * height, and no amalgam standing at `spawn` in it.
 */
const standingCells = (solid: SolidAt, [sx, , sz]: Vec3, spawn: Vec3): [number, number][] => {
  const envelope = amalgam.spawnEnvelope!;
  const bodyCourses = Math.ceil(PLAYER.height / BLOCK_SIZE);
  const clear = (x: number, z: number) => {
    for (let y = 1; y <= bodyCourses; y++) {
      if (solid(x, y, z)) {
        return false;
      }
    }
    return true;
  };
  const standable = (x: number, z: number) =>
    x >= -MARGIN &&
    z >= -MARGIN &&
    x < sx + MARGIN &&
    z < sz + MARGIN &&
    solid(x, 0, z) &&
    clear(x, z) &&
    !(
      Math.abs(x + 0.5 - spawn[0]) * BLOCK_SIZE < envelope.halfWidthMetres &&
      Math.abs(z + 0.5 - spawn[2]) * BLOCK_SIZE < envelope.halfDepthMetres
    );
  const reached = new Map<string, [number, number]>([[`${-MARGIN},${-MARGIN}`, [-MARGIN, -MARGIN]]]);
  const queue: [number, number][] = [[-MARGIN, -MARGIN]];
  while (queue.length > 0) {
    const [x, z] = queue.pop()!;
    for (const next of [
      [x + 1, z],
      [x - 1, z],
      [x, z + 1],
      [x, z - 1],
    ] as [number, number][]) {
      const key = `${next[0]},${next[1]}`;
      if (!reached.has(key) && standable(...next)) {
        reached.set(key, next);
        queue.push(next);
      }
    }
  }
  return [...reached.values()];
};

it('keeps a player outside the holding pen rail out of the amalgam strike, yet open to a shot over it', () => {
  const { world, size, spawn } = stampedPen();
  const entities = new BlockEntities(registry);
  const solid = worldSolid(world, registry, entities);
  const away = ([x, z]: [number, number]) => Math.hypot(x + 0.5 - spawn[0], z + 0.5 - spawn[2]);
  const nearest = standingCells(solid, size, spawn).reduce((best, cell) => (away(cell) < away(best) ? cell : best));
  const playerPos: Vec3 = [nearest[0] + 0.5, 1, nearest[1] + 0.5];

  const system = new ActorSystem({
    isSolid: solid,
    isOpaque: worldOpaque(world, registry, entities),
    meleeBlocker: worldMeleeBlocker(world, registry, { entities }),
    player: () => ({
      pos: playerPos,
      facing: [0, 0, -1],
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: PLAYER.eye,
      chestHeightMetres: PLAYER.eye * PLAYER.chestEyeFraction,
    }),
    dayPhase: () => dayStateAtHour(12),
    blockSize: BLOCK_SIZE,
    physics: physicsFor(makeScale(BLOCK_SIZE)),
    tuning: TEST_SENSE_TUNING,
    hurtPlayer: () => undefined,
    actorFigureFiles: stackActorFigureFiles(registry),
  });
  const toward: Vec3 = [playerPos[0] - spawn[0], 0, playerPos[2] - spawn[2]];
  const id = system.add(amalgam, spawn, toward.map((v) => v / Math.hypot(...toward)) as Vec3);
  const caged = system.store.get(id)!;
  const distance = () => Math.hypot(caged.body.pos[0] - playerPos[0], caged.body.pos[2] - playerPos[2]);
  const startDistance = distance();

  let chased = false;
  let struck = false;
  for (let tick = 0; tick < WATCH_SIM_SECONDS / TICK; tick++) {
    system.tick(TICK);
    chased ||= caged.agent!.mode === 'chase';
    struck ||= caged.attackWindup > 0;
  }
  expect(chased, 'the amalgam sees the player through the mesh').toBe(true);
  expect(struck, 'the amalgam starts a strike at a player outside the rail').toBe(false);
  expect(distance(), 'the amalgam presses toward the player').toBeLessThan(startDistance);

  // A standing player's shot over the rail and the cage's mesh into the amalgam's upper body.
  const eye: Vec3 = [playerPos[0], playerPos[1] + PLAYER.eye / BLOCK_SIZE, playerPos[2]];
  const height = amalgam.spawnEnvelope!.heightMetres / BLOCK_SIZE;
  const directions = [0.6, 0.7, 0.8].map((fraction) => {
    const aim: Vec3 = [
      caged.body.pos[0] - eye[0],
      caged.body.pos[1] + height * fraction - eye[1],
      caged.body.pos[2] - eye[2],
    ];
    const length = Math.hypot(...aim);
    return aim.map((v) => v / length) as Vec3;
  });
  const shot = system.firePellets({
    damageKind: 'pierce',
    origin: eye,
    directions,
    damage: 1,
    rangeMetres: 100,
    impulse: 0,
  });
  expect(shot.hits, 'pellets of a shot over the rail that strike the amalgam').toBeGreaterThan(0);
});
