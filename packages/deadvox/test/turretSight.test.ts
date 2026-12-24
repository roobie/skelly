import { worldOpaque, worldSolid } from '@skelly/engine/internal/core/collision.ts';
import { BlockEntities, makeScale, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { barrierRegistry, standPiece } from './turretBarriers.ts';

const registry = barrierRegistry();

/** A shambler 4 blocks down +z from a viewpoint, with whatever `barrier` puts between them. */
const yard = (barrier: (world: World, entities: BlockEntities) => void, eyeHeight = 3) => {
  const world = new World();
  const entities = new BlockEntities(registry);
  for (let x = -4; x < 5; x++) {
    for (let z = -2; z < 7; z++) {
      world.setBlock(x, 0, z, registry.blockIds.get('stone')!);
    }
  }
  barrier(world, entities);
  const system = new ActorSystem({
    isSolid: worldSolid(world, registry, entities),
    isOpaque: worldOpaque(world, registry, entities),
    player: () => ({
      pos: [-30, 1, -30],
      facing: [1, 0, 0],
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: 1,
    }),
    dayPhase: () => dayStateAtHour(12),
    blockSize: 0.5,
    physics: physicsFor(makeScale(0.5)),
    tuning: TEST_SENSE_TUNING,
    hurtPlayer: () => undefined,
    actorFigureFiles: stackActorFigureFiles(registry),
  });
  const id = system.add(registry.actors.get('shambler')!, [0.5, 1, 4.5], [0, 0, -1]);
  const origin: Vec3 = [0.5, eyeHeight, 0.5];
  /** Looks, then fires at what was seen; a bullet at the same point too. */
  const shoot = () => {
    const seen = system.sightPoint(origin, id);
    const at = seen ?? [0.5, 3, 4.5];
    const delta = at.map((value, axis) => value - origin[axis]!) as Vec3;
    const direction = delta.map((value) => value / Math.hypot(...delta)) as Vec3;
    const shot = { damageKind: 'heat', origin, directions: [direction], damage: 1, rangeMetres: 10, impulse: 0 };
    return {
      seen,
      beam: system.firePellets(shot, system.sight).hits,
      bullet: system.firePellets(shot).hits,
    };
  };
  return { world, system, id, shoot };
};

const block = (id: string, top: number) => (world: World) => {
  for (let x = -4; x < 5; x++) {
    for (let y = 1; y < top; y++) {
      world.setBlock(x, y, 2, registry.blockIds.get(id)!);
    }
  }
};

describe('what a beam sees and hits', () => {
  it.each([
    ['chain-link', block('chain_link', 9)],
    ['a window pane', standPiece('fixture_window', [-2, 1, 2])],
    ['a see-through panel', standPiece('fixture_panel', [-2, 1, 2])],
  ])('sees through %s and hits what it saw', (_, barrier) => {
    const { seen, beam } = yard(barrier).shoot();
    expect(seen).toBeDefined();
    expect(beam).toBe(1);
  });

  it('keeps bullets stopped by a see-through panel a beam passes', () => {
    expect(yard(standPiece('fixture_panel', [-2, 1, 2])).shoot().bullet).toBe(0);
  });

  it.each([
    ['a wall', block('stone', 9)],
    ['a shut door', standPiece('fixture_door', [0, 1, 2])],
  ])('neither sees nor hits through %s', (_, barrier) => {
    expect(yard(barrier).shoot()).toEqual({ seen: undefined, beam: 0, bullet: 0 });
  });

  it('sees again as soon as what hid the actor is gone', () => {
    const { world, shoot } = yard(block('stone', 9));
    expect(shoot().seen).toBeUndefined();
    block('air', 9)(world);
    expect(shoot().seen).toBeDefined();
  });

  it('takes the head when a low wall hides the torso', () => {
    const open = yard(() => undefined, 4.5).shoot().seen!;
    const { seen, beam } = yard(block('stone', 4), 4.5).shoot();
    expect(seen![1]).toBeGreaterThan(open[1]);
    expect(beam).toBe(1);
  });

  it('does not see an actor that is down', () => {
    const { system, id, shoot } = yard(() => undefined);
    system.store.get(id)!.incapacitated = true;
    expect(shoot().seen).toBeUndefined();
  });
});
