import { actorFigure } from '@skelly/engine/content';
import type { ActorPoseInput } from '@skelly/engine/internal/core/actorPose.ts';
import { type PosedBoneBox, posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import { RampGround } from '@skelly/engine/internal/core/rampGround.ts';
import { slopeRiseAt } from '@skelly/engine/internal/core/rampSurface.ts';
import { World } from '@skelly/engine/internal/core/world.ts';
import { figureVariantOf } from '@skelly/engine/pose';
import type { SolidAt, Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';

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
