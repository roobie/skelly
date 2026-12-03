import { RampGround } from '@skelly/engine/internal/core/rampGround.ts';
import { type RampRead, slopeRiseAt } from '@skelly/engine/internal/core/rampSurface.ts';
import { MESH_REACH, World } from '@skelly/engine/internal/core/world.ts';
import { quatToMat3 } from '@skelly/engine/pose';
import { type Ragdoll, RagdollWorld } from '@skelly/presentation/internal/render/ragdoll.ts';
import type RAPIER from '@skelly/presentation/internal/render/ragdollRapier.ts';
import { expect, it } from 'vitest';
import { ragdollConfig } from '../src/product/ragdoll.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { WORLD_GRAVITY } from './playerFixture.ts';

const BLOCK = 0.5;
const SOFT = 1;
const RUN = MESH_REACH;
/** Soft ground eases a one-block rise over as many cells as a ramp reaches. */
const BLOCKS: RampRead['blocks'] = [{ solid: false }, { solid: true, rampLength: RUN }];
/** Half the slope's rise from one cell to the next: a body out by less was not left on the blocks under the slope. */
const TOLERANCE = BLOCK / RUN / 2;
/** Halfway up the slope, where its surface stands half a block over the blocks. */
const MID_SLOPE = (RUN / 2) * BLOCK;
/** The top of the blocks in the column at `x` metres: the bank's where x < 0, the soft ground's elsewhere. */
const blockTop = (x: number): number => (x < 0 ? 2 : 1) * BLOCK;

const humanoid = (): Parameters<RagdollWorld['spawn']>[0]['body'] => {
  const figure = [...stackActorFigureFiles(baseRegistry()).values()].find(({ body }) => body.model === 'humanoid');
  if (!figure) {
    throw new Error('No built humanoid figure');
  }
  return figure.body;
};

/**
 * Soft ground with its top in row 0 and a one-block bank on it where x < 0, eased by one uniform slope that runs down
 * to x = `RUN`. The ragdoll is handed the slopes the game's own ground queries read.
 */
const bank = () => {
  const terrain = new World();
  for (let x = -3 * RUN; x < 3 * RUN; x++) {
    for (let z = -3 * RUN; z < 3 * RUN; z++) {
      terrain.setBlock(x, -1, z, SOFT);
      terrain.setBlock(x, 0, z, SOFT);
      if (x < 0) {
        terrain.setBlock(x, 1, z, SOFT);
      }
    }
  }
  const slopes = new RampGround(terrain, BLOCKS);
  const isSolid = (x: number, y: number, z: number) => BLOCKS[terrain.getBlock(x, y, z)]!.solid;
  /** The ground's height in metres at a point in metres: its blocks' top, raised by the slope lying there. */
  const surfaceAt = (x: number, z: number): number => {
    const [bx, bz] = [x / BLOCK, z / BLOCK];
    const cell = slopes.slopeAt(Math.floor(bx), 1, Math.floor(bz));
    return blockTop(x) + (cell ? slopeRiseAt(cell, bx, bz) : 0) * BLOCK;
  };
  return { terrain, surfaceAt, ground: { blockSize: BLOCK, isSolid, slopeAt: slopes.slopeAt } };
};

type Bank = ReturnType<typeof bank>;

/** Each corner of a corpse's boxes: how far it stands over the ground, and how far the ground there is eased over its blocks. */
const corners = (corpse: Ragdoll, { surfaceAt }: Bank) =>
  corpse.parts.flatMap(({ body }) => {
    const collider = body.collider(0);
    const centre = collider.translation();
    const q = collider.rotation();
    const r = quatToMat3([q.x, q.y, q.z, q.w]);
    const half = (collider.shape as InstanceType<typeof RAPIER.Cuboid>).halfExtents;
    return [0, 1, 2, 3, 4, 5, 6, 7].map((corner) => {
      const local = [half.x, half.y, half.z].map((extent, axis) => ((corner >> axis) & 1 ? extent : -extent));
      const [dx, dy, dz] = [0, 1, 2].map(
        (row) => r[3 * row]! * local[0]! + r[3 * row + 1]! * local[1]! + r[3 * row + 2]! * local[2]!,
      ) as [number, number, number];
      const [x, z] = [centre.x + dx, centre.z + dz];
      return { over: centre.y + dy - surfaceAt(x, z), eased: surfaceAt(x, z) - blockTop(x) };
    });
  });

/** How far the corpse's lowest corner stands over the ground once it has come to rest, under it where negative. */
const restHeight = (world: RagdollWorld, corpse: Ragdoll, fixture: Bank): number => {
  for (let step = 0; step < ragdollConfig.stepBudget; step++) {
    world.advance(ragdollConfig.timestepRealSeconds);
  }
  return Math.min(...corners(corpse, fixture).map(({ over }) => over));
};

/** A corpse let fall from standing halfway up the slope. */
const fall = (world: RagdollWorld, fixture: Bank): Ragdoll =>
  world.spawn({
    body: humanoid(),
    pose: { rotations: {}, root: [0, 0, 0] },
    position: [MID_SLOPE, fixture.surfaceAt(MID_SLOPE, 0), 0],
    yaw: 0,
    direction: -1,
    seed: 17,
    ground: fixture.ground,
  });

it('a corpse rests on the slope while slopes are on, and settles on the ground again when they go or come', async () => {
  const fixture = bank();
  const world = new RagdollWorld(WORLD_GRAVITY, ragdollConfig);
  try {
    const corpse = fall(world, fixture);
    await world.ready;
    expect(Math.abs(restHeight(world, corpse, fixture)), 'slopes on').toBeLessThanOrEqual(TOLERANCE);
    const eased = Math.max(...corners(corpse, fixture).map((corner) => corner.eased));
    expect(eased, 'the body lies where blocks alone would leave it sunk').toBeGreaterThan(2 * TOLERANCE);

    fixture.terrain.ramps.set(false);
    world.groundChanged();
    expect(Math.abs(restHeight(world, corpse, fixture)), 'slopes off').toBeLessThanOrEqual(TOLERANCE);

    fixture.terrain.ramps.set(true);
    world.groundChanged();
    expect(Math.abs(restHeight(world, corpse, fixture)), 'slopes on again').toBeLessThanOrEqual(TOLERANCE);

    world.remove(corpse);
    expect(world.counts(), 'the ground set aside under the body goes with it').toEqual({
      bodies: 0,
      colliders: 0,
      joints: 0,
    });
  } finally {
    world.dispose();
  }
});

it('a corpse settles on the blocks when slopes go, though one past meeting the ground lay on the same slope', async () => {
  const fixture = bank();
  const world = new RagdollWorld(WORLD_GRAVITY, ragdollConfig);
  try {
    const sinking = fall(world, fixture);
    await world.ready;
    restHeight(world, sinking, fixture);
    world.hideColliders(sinking);
    const corpse = fall(world, fixture);
    await world.ready;
    restHeight(world, corpse, fixture);

    fixture.terrain.ramps.set(false);
    world.groundChanged();
    // The sinking corpse goes while the other still falls, as its sink ends whenever it ends.
    world.advance(ragdollConfig.timestepRealSeconds);
    world.remove(sinking);
    expect(Math.abs(restHeight(world, corpse, fixture)), 'slopes off').toBeLessThanOrEqual(TOLERANCE);
  } finally {
    world.dispose();
  }
});
