import { requireDayCycle } from '@skelly/engine/content';
import type { Actor } from '@skelly/engine/internal/core/actorState.ts';
import { hordeSpread } from '@skelly/engine/internal/core/hordeSpread.ts';
import { SimulationTerrain } from '@skelly/engine/internal/core/simulationTerrain.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import { spawnOverlappingSolidBlock } from '@skelly/engine/internal/core/spawnClearance.ts';
import { createTerrainEvaluator } from '@skelly/engine/internal/core/terrainEvaluator.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { type ActorSystem as CoreActorSystem, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { BlockEntities, CHUNK, makeScale, toChunk, type Vec3, worldSolid } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const { registry } = startupContent();
const scale = makeScale(0.5);
const agents = [...registry.actors.values()].filter((type) => type.agent);
const mass = agents.find((type) => type.model === 'fused-mass')!;
const humanoid = agents.find((type) => type.model !== 'fused-mass')!;
const KINDS = [
  { type: humanoid, count: 24 },
  { type: mass, count: 1 },
];
const MEMBERS = 25;

const player: PlayerSense = {
  pos: [4000, 1, 0],
  facing: [0, 0, 1],
  movement: 'still',
  lit: false,
  lightSeenFrom: 0,
  eyeHeightMetres: 1.3,
  chestHeightMetres: FIXTURE_CHEST_METRES,
  stance: 'standing',
};

type Solid = (x: number, y: number, z: number) => boolean;

const release = (system: CoreActorSystem, center: Vec3): readonly Actor[] => {
  system.releaseHordes('fixture', KINDS, { center, target: [center[0] + 200, center[1], center[2]] });
  return [...system.store.entries()].map(([, actor]) => actor);
};

const released = (
  isSolid: Solid,
  center: Vec3,
  ground: { floor?: (x: number, z: number) => number; liquid?: Solid } = {},
) => {
  const water = { id: 'water', verticalMetresPerSimSecond: 1, eyeClearanceMetres: 0.1, pace: [1, 1, 1] };
  const system = new ActorSystem({
    player: () => player,
    isSolid,
    liquid: (x, y, z) => (ground.liquid?.(x, y, z) ? (water as never) : undefined),
    terrainFloor: ground.floor,
    isOpaque: () => false,
    blockSize: scale.blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 43_200),
    hurtPlayer: () => undefined,
    actorFigureFiles: stackActorFigureFiles(registry),
    seed: 1,
  });
  return release(system, center);
};

/** Members whose body box holds a solid block, and members with nothing under them. */
const faults = (members: readonly Actor[], isSolid: Solid) => ({
  inside: members.filter(({ body }) => spawnOverlappingSolidBlock(body.pos, body, isSolid) !== undefined).length,
  hanging: members.filter(
    ({ body }) =>
      spawnOverlappingSolidBlock([body.pos[0], body.pos[1] - 1, body.pos[2]], { ...body, height: 1 }, isSolid) ===
      undefined,
  ).length,
});

describe('where the members of a release stand', () => {
  it('stands a small body and a fused mass on a hillside, not inside it', () => {
    /** The level a body's feet rest at: the hillside drops a block every third cell. */
    const floor = (x: number) => 8 - Math.floor(x / 3);
    const isSolid: Solid = (x, y) => y < floor(x);
    const members = released(isSolid, [0, floor(0), 0], { floor });
    expect(members).toHaveLength(MEMBERS);
    expect(faults(members, isSolid)).toEqual({ inside: 0, hanging: 0 });
  });

  it('passes over a spot a trunk or wall has taken, and loses nobody', () => {
    const taken = hordeSpread(KINDS, scale.blockSize)
      .flatMap((offsets) => offsets.slice(0, 1))
      .map(([x, , z]) => [Math.floor(x), Math.floor(z)]);
    const isSolid: Solid = (x, y, z) => y < 1 || (y < 12 && taken.some(([tx, tz]) => tx === x && tz === z));
    const members = released(isSolid, [0, 1, 0]);
    expect(members).toHaveLength(MEMBERS);
    expect(faults(members, isSolid)).toEqual({ inside: 0, hanging: 0 });
  });

  it('keeps members out of water too deep to stand in', () => {
    const isSolid: Solid = (_x, y) => y < 1;
    const liquid: Solid = (x, y) => x >= 0 && y >= 1 && y < 5;
    const members = released(isSolid, [0, 1, 0], { liquid });
    expect(members).toHaveLength(MEMBERS);
    expect(members.filter(({ body }) => body.pos[0] >= 0)).toEqual([]);
  });

  it('places every member clear of the blocks where no spot can hold one', () => {
    // A lattice of posts closer than any body is wide, far past the reach of the search.
    const isSolid: Solid = (x, y, z) => y < 1 || (y < 3 && x % 2 === 0 && z % 2 === 0);
    const members = released(isSolid, [0, 1, 0]);
    expect(members).toHaveLength(MEMBERS);
    expect(faults(members, isSolid).inside).toBe(0);
  });

  it('stands them in the same places on edited hills whether or not the columns are loaded', () => {
    const block = registry.blockIds.get('concrete')!;
    const placedAt = (loaded: boolean) => {
      const evaluator = createTerrainEvaluator({
        seed: 11,
        scale,
        blocks: { grass: block, dirt: block, rock: block, sand: block, water: block },
        shape: {
          minHeightMetres: 0,
          maxHeightMetres: 12,
          beachBelowMetres: 0,
          dirtDepthMetres: 1,
          featureSizeMetres: 12,
          octaves: 2,
        },
        site: { kind: 'natural' },
        structures: [],
      });
      const world = new SimulationTerrain(evaluator);
      const floor = (x: number, z: number) =>
        evaluator.groundAt(x * scale.blockSize, z * scale.blockSize) / scale.blockSize;
      const center: Vec3 = [320, floor(320, 320), 320];
      // What a player built stays in the world, loaded or not.
      world.setBlock(322, floor(322, 320), 320, block);
      if (loaded) {
        const [from, to] = [toChunk(320 - 4 * CHUNK), toChunk(320 + 4 * CHUNK)];
        for (let cx = from; cx <= to; cx += 1) {
          for (let cz = from; cz <= to; cz += 1) {
            world.arrive(cx, cz);
            world.cacheColumn(evaluator.generateColumn(cx, cz));
          }
        }
      }
      const source: ColumnSource = {
        furnitureIn: () => [],
        lootPointsIn: () => [],
        supplySourcesIn: () => [],
        actorsIn: () => [],
      };
      const solid = (x: number, y: number, z: number) => registry.blocks[world.canonical.getBlock(x, y, z)]!.solid;
      const entities = new BlockEntities(registry);
      const session = createSession({
        registry,
        actorFigureFiles: stackActorFigureFiles(registry),
        world,
        scale,
        seed: 1,
        start: 43_200,
        spawn: [0, floor(0, 0), 0],
        terrainDestruction: { terrain: world.canonical, source },
        terrainFloor: floor,
        entities,
        isSolid: worldSolid(world, registry, entities),
        isOpaque: () => false,
        ready: () => loaded,
        actorReady: () => loaded,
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
      const members = release(session.actors, center);
      expect(faults(members, solid)).toEqual({ inside: 0, hanging: 0 });
      return members.map(({ body }) => [...body.pos]);
    };
    const away = placedAt(false);
    expect(away).toHaveLength(MEMBERS);
    expect(placedAt(true)).toEqual(away);
  });
});
