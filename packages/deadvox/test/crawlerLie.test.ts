import { type ActorDef, actorFigure } from '@skelly/engine/content';
import type { ActorPoseInput } from '@skelly/engine/internal/core/actorPose.ts';
import { type PosedBoneBox, posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import { RampGround } from '@skelly/engine/internal/core/rampGround.ts';
import { slopeRiseAt } from '@skelly/engine/internal/core/rampSurface.ts';
import { World } from '@skelly/engine/internal/core/world.ts';
import { Inventory } from '@skelly/engine/inventory';
import {
  boneVoxelCentres,
  figureVariantOf,
  proneSearchBody,
  proneTorsoIndices,
  voxelBounds,
} from '@skelly/engine/pose';
import type { Actor } from '@skelly/engine/sim';
import { makeScale, type SolidAt, type Vec3 } from '@skelly/engine/world';
import { MobActorMeshes as RenderMobActorMeshes } from '@skelly/presentation/render';
import { describe, expect, it } from 'vitest';
import { ragdollConfig } from '../src/product/ragdoll.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { LOOK_FIXTURE } from './lookFixture.ts';
import { MobActorMeshes } from './mobActorsFixture.ts';
import { physicsFor, WORLD_GRAVITY } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const registry = baseRegistry();
const FIGURES = stackActorFigureFiles(registry);
const CRAWLER = registry.actors.get('crawler')!;
const BLOCK = 0.5;
const grass = registry.blockIds.get('grass')!;
const RUN = registry.blocks[grass]!.rampLength!;

/** Grass with its top in row 0 and a one-block bank on it where x < 0, whose slope falls to x = `RUN`. */
const bank = () => {
  const world = new World();
  for (let x = -2 * RUN; x < 3 * RUN; x++) {
    for (let z = -RUN; z < RUN; z++) {
      for (let y = -1; y <= (x < 0 ? 1 : 0); y++) {
        world.setBlock(x, y, z, grass);
      }
    }
  }
  const isSolid: SolidAt = (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid;
  const { slopeAt } = new RampGround(world, registry.blocks);
  return { world, ground: { isSolid, slopes: slopeAt } };
};

/** The middle of the bank's slope, on the drawn ground. */
const ON_SLOPE = ((x: number, z: number): Vec3 => {
  const { slopes } = bank().ground;
  return [x, 1 + slopeRiseAt(slopes(Math.floor(x), 1, Math.floor(z))!, x, z), z];
})(RUN / 2, 0.5);

/** A crawler in the middle of the bank's slope, crawling up it along -x, upright or resting on `ground`. */
const crawlerUphill = (ground?: ActorPoseInput['ground']): ActorPoseInput => ({
  model: figureVariantOf(CRAWLER),
  seed: 1,
  figure: actorFigure(FIGURES, CRAWLER, 1),
  position: ON_SLOPE,
  facing: [-1, 0, 0],
  headYaw: 0,
  gaitPhase: 0,
  speed: 0,
  chasing: false,
  attackWindup: 0,
  attackWindupSeconds: 0.8,
  severed: [],
  blockSize: BLOCK,
  ...(ground ? { ground } : {}),
});

const boxesOf = (input: ActorPoseInput): PosedBoneBox[] => Object.values(posedHumanoidRegionBoxes(input)).flat();

describe('a crawling body on sloped ground', () => {
  it('lies its hit regions along the slope it crawls up: the farther up a region, the more it rises', () => {
    const { ground } = bank();
    const level = boxesOf(crawlerUphill());
    const laid = boxesOf(crawlerUphill(ground));
    // Up the slope is -x; each region's rise over its level pose, against how far up the slope it reaches.
    const rises = laid.map((box, index) => ({
      uphill: -level[index]!.center[0],
      rise: box.center[1] - level[index]!.center[1],
    }));
    rises.sort((a, b) => a.uphill - b.uphill);
    const [back, front] = [rises[0]!, rises.at(-1)!];
    // A body lying along the slope rises by the slope's grade along it; half that tells it from a level body.
    expect(front.rise - back.rise).toBeGreaterThan((front.uphill - back.uphill) / RUN / 2);
  });

  it('poses as on level ground while slopes are off', () => {
    const { world, ground } = bank();
    world.ramps.set(false);
    expect(boxesOf(crawlerUphill(ground))).toEqual(boxesOf(crawlerUphill()));
  });
});

describe('a crawling body drawn on sloped ground', () => {
  /** Actors on the bank, the player far off, drawn by a renderer reading the same slopes. */
  const drawnBank = (inventory?: Inventory) => {
    const { ground } = bank();
    const system = new ActorSystem({
      tuning: TEST_SENSE_TUNING,
      isOpaque: ground.isSolid,
      isSolid: ground.isSolid,
      player: () => ({
        pos: [100, 1, 100],
        facing: [0, 0, 1],
        movement: 'still',
        lit: false,
        lightSeenFrom: 40,
        eyeHeightMetres: 1.3,
        chestHeightMetres: FIXTURE_CHEST_METRES,
      }),
      dayPhase: () => dayStateAtHour(12),
      blockSize: BLOCK,
      physics: { ...physicsFor(makeScale(BLOCK)), slopes: ground.slopes },
      hurtPlayer: () => undefined,
      actorFigureFiles: FIGURES,
      ...(inventory ? { inventory } : {}),
    });
    const renderer = new MobActorMeshes(BLOCK, 2, { actors: registry.actors, actorFigureFiles: FIGURES });
    renderer.setWorld(ground.isSolid, BLOCK, ground.slopes);
    /** Adds an actor and lets it settle onto the ground. */
    const settled = (type: ActorDef, at: Vec3) => {
      const id = system.add(type, at, [-1, 0, 0]);
      const actor = system.store.get(id)!;
      for (let tick = 0; tick < 120 && !actor.body.onGround; tick++) {
        system.tick(1 / 60);
      }
      if (!actor.body.onGround) {
        throw new Error(`${type.id} never came to rest on the bank`);
      }
      return { id, actor };
    };
    return { system, renderer, settled, ground };
  };

  it('starts the ragdoll of a crawler killed on a slope from the body as it lay, not level', async () => {
    const { system, renderer, settled } = drawnBank();
    try {
      const { id, actor } = settled(CRAWLER, [ON_SLOPE[0], ON_SLOPE[1] + 0.1, ON_SLOPE[2]]);
      renderer.sync(system.store);
      const bones = actorFigure(FIGURES, CRAWLER, actor.figureSeed).body.bones.map(({ id: bone }) => bone);
      const alive = bones.map((bone) => renderer.boneMatrix(id, bone)!);
      // The same body drawn with no ground to lie along, so the live draw is shown to lie along the slope.
      const levelRenderer = new MobActorMeshes(BLOCK, 2, { actors: registry.actors, actorFigureFiles: FIGURES });
      levelRenderer.sync(system.store);
      const level = bones.map((bone) => levelRenderer.boneMatrix(id, bone)!);
      levelRenderer.dispose();
      // Bone translations sit in cells 3, 7 and 11; up the slope is -x.
      const byX = alive.map((matrix, index) => ({ x: matrix[3]!, index })).sort((a, b) => a.x - b.x);
      const [uphill, downhill] = [byX[0]!, byX.at(-1)!];
      const rise = (draw: readonly (readonly number[])[]) => draw[uphill.index]![7]! - draw[downhill.index]![7]!;
      // A body lying along the slope rises by its grade between its ends; half that tells it from a level body.
      expect(rise(alive) - rise(level)).toBeGreaterThan((downhill.x - uphill.x) / RUN / 2);
      system.store.remove(id);
      renderer.actorDied(id, actor);
      renderer.sync(system.store);
      bones.forEach((bone, index) => {
        renderer.boneMatrix(id, bone)!.forEach((value, cell) => {
          expect(value, `${bone}[${cell}]`).toBeCloseTo(alive[index]![cell]!, 4);
        });
      });
      await renderer.whenCorpsesReady();
    } finally {
      renderer.dispose();
    }
  });

  it('reloads a saved corpse along its ground with the whole torso contained at zero drift', () => {
    const inventory = new Inventory(registry);
    const { system, renderer: liveRenderer, ground, settled } = drawnBank(inventory);
    liveRenderer.dispose();
    const { id, actor } = settled(registry.actors.get('shambler')!, [ON_SLOPE[0], ON_SLOPE[1] + 0.1, ON_SLOPE[2]]);
    system.injureVitals(id, 1000);
    expect(system.store.get(id)).toBeUndefined();
    const restored = Inventory.restoreState(registry, inventory.snapshotState());
    const [record] = restored.deadBodies.values();
    expect(record).toBeDefined();
    expect(record!.sourceActorId).toBeUndefined();
    const savedPlace = [...record!.body.pos];
    const savedFacing = [...record!.facing];
    const figure = actorFigure(FIGURES, actor.type, actor.figureSeed).body;
    const renderer = new RenderMobActorMeshes(BLOCK, 2, {
      look: LOOK_FIXTURE.mobActors,
      maxCorpses: 2,
      handlingReachMetres: 1,
      gravityMetresPerSimSecondSquared: WORLD_GRAVITY,
      ragdoll: { ...ragdollConfig, downedDriftMetres: 0 },
      actorFigureFiles: FIGURES,
      actors: registry.actors,
      savedBodies: restored.deadBodies,
    });
    renderer.setWorld(ground.isSolid, BLOCK, ground.slopes);
    const drawId = -record!.id;
    const checkTorso = (): void => {
      const proxy = proneSearchBody(figure, record!.body.pos, BLOCK, 0);
      const low = [proxy.pos[0] - proxy.halfWidth, proxy.pos[1], proxy.pos[2] - proxy.halfWidth].map((v) => v * BLOCK);
      const high = [proxy.pos[0] + proxy.halfWidth, proxy.pos[1] + proxy.height, proxy.pos[2] + proxy.halfWidth].map(
        (v) => v * BLOCK,
      );
      const torso = proneTorsoIndices(figure);
      expect(torso.length).toBeGreaterThan(0);
      for (const index of torso) {
        const matrix = renderer.boneMatrix(drawId, figure.bones[index]!.id)!;
        expect(matrix).toBeDefined();
        for (const corner of voxelBounds(boneVoxelCentres(figure, [index]), figure.voxelSize).corners) {
          const point = [0, 1, 2].map(
            (axis) =>
              matrix[axis * 4]! * corner[0] +
              matrix[axis * 4 + 1]! * corner[1] +
              matrix[axis * 4 + 2]! * corner[2] +
              matrix[axis * 4 + 3]!,
          );
          for (let axis = 0; axis < 3; axis++) {
            expect(point[axis]!).toBeGreaterThanOrEqual(low[axis]! - 1e-6);
            expect(point[axis]!).toBeLessThanOrEqual(high[axis]! + 1e-6);
          }
        }
      }
      expect(record!.body.pos).toEqual(savedPlace);
      expect(record!.facing).toEqual(savedFacing);
    };
    try {
      renderer.sync(system.store);
      const root = figure.bones[0]!.id;
      const tilted = renderer.boneMatrix(drawId, root)!;
      expect(tilted).toBeDefined();
      // The canonical spine faces uphill; a level reload loses its vertical rise.
      expect(tilted[5]!).toBeGreaterThan(Math.hypot(tilted[1]!, tilted[9]!) / RUN / 2);
      checkTorso();
      renderer.setWorld(ground.isSolid, BLOCK, () => undefined);
      renderer.groundChanged();
      renderer.sync(system.store);
      const level = renderer.boneMatrix(drawId, root)!;
      expect(Math.abs(level[5]!)).toBeLessThan(1e-6);
      checkTorso();
    } finally {
      renderer.dispose();
    }
  });

  it('poses a moving crawler again as it moves, and not a moving shambler, whose pose where it is does not shape', () => {
    const { system, renderer, settled } = drawnBank();
    const posed: Actor[] = [];
    const internals = renderer as unknown as {
      posedFrame: (state: unknown, actor: Actor, ...rest: unknown[]) => unknown;
    };
    const original = internals.posedFrame.bind(renderer);
    internals.posedFrame = (state, actor, ...rest) => {
      posed.push(actor);
      return original(state, actor, ...rest);
    };
    try {
      const crawler = settled(CRAWLER, [ON_SLOPE[0], ON_SLOPE[1] + 0.1, ON_SLOPE[2]]).actor;
      const shambler = settled(registry.actors.get('shambler')!, [2 * RUN, 1.1, 0.5]).actor;
      renderer.sync(system.store);
      for (const actor of [crawler, shambler]) {
        actor.body.pos[0] -= 0.25;
        actor.renderPrevious = { ...actor.renderPrevious, pos: [...actor.body.pos] };
      }
      posed.length = 0;
      renderer.sync(system.store);
      expect(posed).toContain(crawler);
      expect(posed).not.toContain(shambler);
    } finally {
      renderer.dispose();
    }
  });
});
