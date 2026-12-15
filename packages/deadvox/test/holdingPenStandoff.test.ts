// The research campus's holding pen keeps its amalgam a fight only for a player who shoots it. Every place a player
// can stand outside its stand-off rail lies further from the cage than the amalgam's reach plus its strike's offset
// from its centre, no sprint and jump at the rail carries a player over it, the caged amalgam sees the nearest such
// player yet starts no strike, and a shot over the rail still reaches it. The rail's reason is in
// `packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-research-campus.libsonnet`, `holdingPen`.
import { fusedMassStrikeOrigin } from '@skelly/engine/internal/core/fusedMassFigure.ts';
import { CONTACT_SKIN } from '@skelly/engine/internal/core/physics.ts';
import { compileTemplate } from '@skelly/engine/internal/core/templates.ts';
import { steer } from '@skelly/engine/internal/game/player.ts';
import { actorAttackReachMetres, createPlayerBody, physicsFor } from '@skelly/engine/sim';
import {
  BLOCK_SIZE,
  BlockEntities,
  makeScale,
  type SolidAt,
  stepBody,
  type Vec3,
  World,
  worldBricks,
  worldMeleeBlocker,
  worldOpaque,
  worldSolid,
} from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const TEMPLATE = 'campus_holding_pen';
/** Open ground round the template, so the cells just outside its rail are ground a player stands on. */
const MARGIN = 4;
const TICK = 1 / 60;
/** Sim seconds for the amalgam to notice the player and press against its cage toward them. */
const WATCH_SIM_SECONDS = 8;
/** Sim seconds of a sprinting, jumping run at the rail, long enough to cross the gap beyond it. */
const RUN_SIM_SECONDS = 4;

const { registry } = startupContent();
const amalgam = registry.actors.get('amalgam')!;
const player = registry.player.get('player')!;
const scale = makeScale(BLOCK_SIZE);
type Cell = [number, number];
const keyOf = ([x, z]: Cell) => `${x},${z}`;

/** The holding pen stamped on open ground, its layer 0 on the ground course. */
const stampedPen = () => {
  const definition = registry.templates.get(TEMPLATE)!;
  const template = compileTemplate(registry, definition);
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
  if (!(marker && definition.access)) {
    throw new Error(`${TEMPLATE} needs an ${amalgam.id} marker and an entrance`);
  }
  const spawn: Vec3 = [marker.pos[0] + 0.5, marker.pos[1], marker.pos[2] + 0.5];
  const [ex, , ez] = definition.access.entrance;
  return { world, size: template.size, spawn, entrance: [ex, ez] as Cell };
};

const neighbours = ([x, z]: Cell): Cell[] => [
  [x + 1, z],
  [x - 1, z],
  [x, z + 1],
  [x, z - 1],
];

/** Every cell of `start`'s 4-connected region where `open` holds. */
const flood = (start: Cell, open: (x: number, z: number) => boolean): Cell[] => {
  const reached = new Map<string, Cell>([[keyOf(start), start]]);
  const queue: Cell[] = [start];
  while (queue.length > 0) {
    for (const next of neighbours(queue.pop()!)) {
      if (!reached.has(keyOf(next)) && open(...next)) {
        reached.set(keyOf(next), next);
        queue.push(next);
      }
    }
  }
  return [...reached.values()];
};

/**
 * Every cell a player stands in, walking from the open ground's corner: a floor under it, air through a body's
 * height, and no amalgam standing at `spawn` in it. A block at body height is a wall here; the run-up case proves
 * the player's own step and jump keep the rail one.
 */
const standingCells = (blocked: SolidAt, [sx, , sz]: Vec3, spawn: Vec3): Cell[] => {
  const envelope = amalgam.spawnEnvelope!;
  const bodyCourses = Math.ceil(player.height / BLOCK_SIZE);
  const clear = (x: number, z: number) => {
    for (let y = 1; y <= bodyCourses; y++) {
      if (blocked(x, y, z)) {
        return false;
      }
    }
    return true;
  };
  return flood(
    [-MARGIN, -MARGIN],
    (x, z) =>
      x >= -MARGIN &&
      z >= -MARGIN &&
      x < sx + MARGIN &&
      z < sz + MARGIN &&
      blocked(x, 0, z) &&
      clear(x, z) &&
      !(
        Math.abs(x + 0.5 - spawn[0]) * BLOCK_SIZE < envelope.halfWidthMetres &&
        Math.abs(z + 0.5 - spawn[2]) * BLOCK_SIZE < envelope.halfDepthMetres
      ),
  );
};

/** The cells, `[x0, z0, x1, z1]` inclusive, of the box round the cage's mesh: the first solid ring out from `spawn`. */
const cageBox = (blocked: SolidAt, spawn: Vec3): [number, number, number, number] => {
  let x = Math.floor(spawn[0]);
  const z = Math.floor(spawn[2]);
  while (!blocked(x, 1, z)) {
    x -= 1;
    if (x < 0) {
      throw new Error('no cage mesh west of the amalgam marker');
    }
  }
  const mesh = flood([x, z], (cx, cz) => blocked(cx, 1, cz));
  const xs = mesh.map(([cx]) => cx);
  const zs = mesh.map(([, cz]) => cz);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
};

/** The horizontal gap in metres between a cell and a box of cells, nearest edge to nearest edge. */
const gapMetres = ([x, z]: Cell, [x0, z0, x1, z1]: [number, number, number, number]) =>
  Math.hypot(Math.max(x0 - (x + 1), x - (x1 + 1), 0), Math.max(z0 - (z + 1), z - (z1 + 1), 0)) * BLOCK_SIZE;

const pen = stampedPen();
const entities = new BlockEntities(registry);
const solid = worldSolid(pen.world, registry, entities);
const standing = standingCells(solid, pen.size, pen.spawn);
const standingKeys = new Set(standing.map(keyOf));
const away = ([x, z]: Cell) => Math.hypot(x + 0.5 - pen.spawn[0], z + 0.5 - pen.spawn[2]);
const nearest = standing.reduce((best, cell) => (away(cell) < away(best) ? cell : best));

const cagedSystem = (playerPos: Vec3) => {
  const system = new ActorSystem({
    isSolid: solid,
    solidBricks: worldBricks(pen.world, registry, entities),
    isOpaque: worldOpaque(pen.world, registry, entities),
    meleeBlocker: worldMeleeBlocker(pen.world, registry, { entities }),
    player: () => ({
      pos: playerPos,
      facing: [0, 0, -1],
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: player.eye,
      chestHeightMetres: player.eye * player.chestEyeFraction,
    }),
    dayPhase: () => dayStateAtHour(12),
    blockSize: BLOCK_SIZE,
    physics: physicsFor(scale, player),
    tuning: TEST_SENSE_TUNING,
    hurtPlayer: () => undefined,
    actorFigureFiles: stackActorFigureFiles(registry),
  });
  const toward: Vec3 = [playerPos[0] - pen.spawn[0], 0, playerPos[2] - pen.spawn[2]];
  const id = system.add(amalgam, pen.spawn, toward.map((v) => v / Math.hypot(...toward)) as Vec3);
  return { system, caged: system.store.get(id)! };
};

describe('the research campus holding pen', () => {
  it('walks a player round the whole rail, up to the apron at its entrance', () => {
    expect(standingKeys.has(keyOf(pen.entrance)), 'the entrance cell is reached').toBe(true);
  });

  it('keeps the cage clear of every standing place by the amalgam reach plus its strike offset', () => {
    const { system, caged } = cagedSystem([nearest[0] + 0.5, 1, nearest[1] + 0.5]);
    const built = system.figureFor(amalgam, caged.figureSeed);
    const reach = actorAttackReachMetres(caged, built.body);
    const origin = fusedMassStrikeOrigin(built.fusedMass!, caged.facing);
    const strike = reach + Math.hypot(origin[0], origin[2]);
    const cage = cageBox(solid, pen.spawn);
    const closest = Math.min(...standing.map((cell) => gapMetres(cell, cage)));
    expect(closest, 'metres from the cage to the nearest standing place').toBeGreaterThanOrEqual(strike);
  });

  it('turns back a player sprinting at the rail from each side and jumping at any moment of the run-up', () => {
    const [px, pz] = [Math.floor(pen.spawn[0]), Math.floor(pen.spawn[2])];
    const onAxis = (cell: Cell) => cell[0] === px || cell[1] === pz;
    const runUps = [
      (cell: Cell) => cell[0] < px,
      (cell: Cell) => cell[0] > px,
      (cell: Cell) => cell[1] < pz,
      (cell: Cell) => cell[1] > pz,
    ].map((side) =>
      standing.filter((cell) => onAxis(cell) && side(cell)).reduce((a, b) => (away(a) > away(b) ? a : b)),
    );
    const params = physicsFor(scale, player);
    /** Where a sprint toward the cage ends, jumping from `jumpTick` on, and the tick it first stalled. */
    const run = ([x, z]: Cell, jumpTick: number) => {
      const body = createPlayerBody(scale, [x + 0.5, 1 + CONTACT_SKIN, z + 0.5], player);
      body.onGround = true;
      const yaw = Math.atan2(-(pen.spawn[0] - body.pos[0]), -(pen.spawn[2] - body.pos[2]));
      let stalled = Number.POSITIVE_INFINITY;
      for (let tick = 0; tick < RUN_SIM_SECONDS / TICK; tick++) {
        const intent = { forward: 1, right: 0, jump: tick >= jumpTick, sprint: true, walk: false };
        const [fromX, , fromZ] = body.pos;
        steer(body, scale, { yaw, intent }, player);
        stepBody(body, TICK, solid, params);
        if (body.pos[0] === fromX && body.pos[2] === fromZ) {
          stalled = Math.min(stalled, tick);
        }
      }
      return { at: [Math.floor(body.pos[0]), Math.floor(body.pos[2])] as Cell, stalled };
    };
    for (const start of runUps) {
      // A run without a jump stalls at the rail; a jump begun at any tick before that is a run-up to try.
      const { at, stalled } = run(start, Number.POSITIVE_INFINITY);
      expect(standingKeys.has(keyOf(at)) && Number.isFinite(stalled), `a run from ${keyOf(start)} stalls`).toBe(true);
      for (let jumpTick = 0; jumpTick <= stalled; jumpTick++) {
        const landed = run(start, jumpTick).at;
        expect(standingKeys.has(keyOf(landed)), `a run from ${keyOf(start)} jumping at tick ${jumpTick}`).toBe(true);
      }
    }
  });

  it('lets the amalgam see a player at the nearest standing place, but not strike, and a shot over the rail hit', () => {
    const playerPos: Vec3 = [nearest[0] + 0.5, 1, nearest[1] + 0.5];
    const { system, caged } = cagedSystem(playerPos);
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
    const eye: Vec3 = [playerPos[0], playerPos[1] + player.eye / BLOCK_SIZE, playerPos[2]];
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
});
