import { requireDayCycle } from '@skelly/engine/content';
import type { Actor } from '@skelly/engine/internal/core/actorState.ts';
import { hordeSpread } from '@skelly/engine/internal/core/hordeSpread.ts';
import { SimulationTerrain } from '@skelly/engine/internal/core/simulationTerrain.ts';
import type { ColumnSource, FurnitureSpawn } from '@skelly/engine/internal/core/site.ts';
import { spawnOverlappingSolidBlock } from '@skelly/engine/internal/core/spawnClearance.ts';
import { createTerrainEvaluator } from '@skelly/engine/internal/core/terrainEvaluator.ts';
import { deepWater, waterAtFeet } from '@skelly/engine/internal/core/water.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { type ActorSystem as CoreActorSystem, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { BlockEntities, makeScale, toChunk, type Vec3, worldSolid } from '@skelly/engine/world';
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
  { type: humanoid, count: 12 },
  { type: mass, count: 1 },
];
const MEMBERS = 13;
const TICK = 1 / 20;
/** Where the spread puts its first humanoid, from the release centre. */
const FIRST = hordeSpread(KINDS, scale.blockSize)[0]![0]!;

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

interface Ground {
  floor?: (x: number, z: number) => number;
  liquid?: Solid;
  loaded?: () => boolean;
  physics?: Partial<ReturnType<typeof physicsFor>>;
}

const WATER = { id: 'water', verticalMetresPerSimSecond: 1, eyeClearanceMetres: 0.1, pace: [1, 1, 1] } as never;

const systemOn = (isSolid: Solid, { floor, liquid, loaded, physics }: Ground = {}) => {
  const liquidAt = (x: number, y: number, z: number) => (liquid?.(x, y, z) ? WATER : undefined);
  return new ActorSystem({
    player: () => player,
    isSolid,
    liquid: liquidAt,
    isLoaded: loaded,
    terrainFloor: floor,
    isOpaque: () => false,
    blockSize: scale.blockSize,
    physics: { ...physicsFor(scale), ...physics },
    tuning: TEST_SENSE_TUNING,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 43_200),
    hurtPlayer: () => undefined,
    actorFigureFiles: stackActorFigureFiles(registry),
    seed: 1,
  });
};

const membersOf = (system: CoreActorSystem): readonly Actor[] => [...system.store.entries()].map(([, actor]) => actor);

const release = (system: CoreActorSystem, center: Vec3): readonly Actor[] => {
  system.releaseHordes('fixture', KINDS, { center, target: [center[0] + 200, center[1], center[2]] });
  return membersOf(system);
};

/** Ticks, each too short to walk in, until every placed member has been asked. */
const settle = (system: CoreActorSystem): void => {
  let steps = 0;
  do {
    system.tick(1e-6);
    steps += 1;
  } while (steps < MEMBERS && membersOf(system).some(({ awaitsGround }) => awaitsGround));
};

/** A release once it has settled. */
const released = (isSolid: Solid, center: Vec3, ground: Ground = {}) => {
  const system = systemOn(isSolid, ground);
  release(system, center);
  settle(system);
  return membersOf(system);
};

/** Members whose body box holds a solid block, and members with nothing within a step under them. */
const faults = (members: readonly Actor[], isSolid: Solid) => ({
  inside: members.filter(({ body }) => spawnOverlappingSolidBlock(body.pos, body, isSolid) !== undefined).length,
  hanging: members.filter(
    ({ body }) =>
      spawnOverlappingSolidBlock([body.pos[0], body.pos[1] - 1.1, body.pos[2]], { ...body, height: 1.1 }, isSolid) ===
      undefined,
  ).length,
});

describe('where the members of a release stand', () => {
  it('stands small bodies and a fused mass on a hillside, from which they walk to their target', () => {
    /** The level a body's feet rest at: the hillside drops a block every third cell. */
    const floor = (x: number) => 40 - Math.floor(x / 3);
    const isSolid: Solid = (x, y) => y < floor(x);
    const system = systemOn(isSolid, { floor });
    const from = release(system, [0, floor(0), 0]).map(({ body }) => [...body.pos]);
    expect(faults(membersOf(system), isSolid)).toEqual({ inside: 0, hanging: 0 });
    for (let tick = 0; tick < 60 / TICK; tick += 1) {
      system.tick(TICK);
    }
    const walked = membersOf(system).map(
      ({ body }, index) => Math.hypot(body.pos[0] - from[index]![0]!, body.pos[2] - from[index]![2]!) * scale.blockSize,
    );
    expect(walked).toHaveLength(MEMBERS);
    expect(walked.filter((metres) => metres < 5)).toEqual([]);
  });

  it('moves a member out of a trunk to the ground beside it, not up the trunk', () => {
    const [tx, tz] = [Math.floor(FIRST[0]), Math.floor(FIRST[2])];
    const isSolid: Solid = (x, y, z) => y < 1 || (x === tx && z === tz && y < 6);
    const members = released(isSolid, [0, 1, 0]);
    expect(faults(members, isSolid)).toEqual({ inside: 0, hanging: 0 });
    expect(members.filter(({ body }) => body.pos[1] > 1.5)).toEqual([]);
  });

  it('moves no member into a pen it could not step out of', () => {
    // Walls too high to stand on, round pens each just big enough for one small body, out to this far.
    const penned = (x: number, z: number) => Math.max(Math.abs(x), Math.abs(z)) < 13;
    const isSolid: Solid = (x, y, z) =>
      y < 1 || (y < 20 && penned(x, z) && (((x % 3) + 3) % 3 === 0 || ((z % 3) + 3) % 3 === 0));
    const system = systemOn(isSolid);
    const placed = release(system, [0, 1, 0]).map(({ body }) => [...body.pos]);
    // The first is searched for before the physics has pushed anybody sideways.
    system.tick(TICK);
    const [first] = membersOf(system);
    expect(Math.hypot(first!.body.pos[0] - placed[0]![0]!, first!.body.pos[2] - placed[0]![2]!)).toBeGreaterThan(0.5);
    expect(penned(Math.floor(first!.body.pos[0]), Math.floor(first!.body.pos[2]))).toBe(false);
  });

  it('brings members down to ground dug out from under them', () => {
    const isSolid: Solid = (_x, y) => y < 2;
    const members = released(isSolid, [0, 10, 0], { floor: () => 10 });
    expect(faults(members, isSolid)).toEqual({ inside: 0, hanging: 0 });
  });

  it('brings a fused mass out of a slope, where the flesh that meets the ground is not at its foot', () => {
    const isSolid: Solid = (_x, y, z) => y < 2 + 2 * z;
    const system = systemOn(isSolid, { floor: () => -10 });
    system.releaseHordes('fixture', [{ type: mass, count: 4 }], { center: [0, -10, 0], target: [200, 10, 0] });
    settle(system);
    // Its flesh, not its box, is what meets the ground.
    const buried = membersOf(system).filter(({ body }) => system.shapeOf(body)!.overlapsTerrain(body.pos));
    expect(buried.map(({ body }) => body.pos)).toEqual([]);
  });

  it('never moves two actors into one place', () => {
    const isSolid: Solid = (_x, y) => y < 5;
    const system = systemOn(isSolid);
    for (let index = 0; index < 3; index += 1) {
      system.addOccupant(humanoid, [0, 1, 0], [0, 0, -1]);
    }
    settle(system);
    const [a, b, c] = membersOf(system).map(({ body }) => body.pos);
    const apart = [
      [a!, b!],
      [a!, c!],
      [b!, c!],
    ].map(([left, right]) => Math.hypot(left![0] - right![0]!, left![2] - right![2]!));
    expect(Math.min(...apart)).toBeGreaterThan(membersOf(system)[0]!.body.halfWidth);
  });

  it('puts no member into water too deep to stand in', () => {
    const [tx, tz] = [Math.floor(FIRST[0]), Math.floor(FIRST[2])];
    // A pool whose bed is nearer than its shore, and whose shore is still in reach.
    const flooded = (x: number, z: number) => Math.abs(x - tx) <= 6 && Math.abs(z - tz) <= 6;
    const isSolid: Solid = (x, y, z) => y < (flooded(x, z) ? -2 : 1) || (x === tx && z === tz && y < 6);
    const liquid: Solid = (x, y, z) => flooded(x, z) && y >= -2 && y < 1;
    const system = systemOn(isSolid, { liquid });
    const placed = release(system, [0, 1, 0]).map(({ body }) => [...body.pos]);
    settle(system);
    const moved = membersOf(system).filter(({ body }, index) =>
      body.pos.some((value, axis) => Math.abs(value - placed[index]![axis]!) > 0.5),
    );
    expect(moved.length).toBeGreaterThan(0);
    const deep = moved.filter(({ body }) => {
      const water = waterAtFeet(body, (x, y, z) => (liquid(x, y, z) ? WATER : undefined));
      return water !== undefined && deepWater(water.depth);
    });
    expect(deep.map(({ body }) => body.pos)).toEqual([]);
  });

  it('leaves a member standing on a vehicle beside a window where it is', () => {
    const isSolid: Solid = (_x, y) => y < 1;
    // A window in reach gives every body a shape of its own in place of the blocks; the vehicle is still under it.
    const window = {
      overlapsTerrain: (pos: Vec3) => pos[1] < 1,
      overlapsTerrainBelow: (pos: Vec3) => pos[1] < 1,
      overlapsBox: () => false,
    };
    const vehicles = { overlaps: (min: Vec3) => min[1] < 4, overlapping: () => [], sweep: () => undefined };
    const system = systemOn(isSolid, { physics: { terrainShapeOf: () => window, vehicles: vehicles as never } });
    release(system, [0, 4, 0]);
    settle(system);
    const humanoids = membersOf(system).filter(({ type }) => type === humanoid);
    expect(humanoids.filter(({ body }) => body.pos[1] < 3)).toEqual([]);
  });

  it('puts a member with no place in reach on top of its own column', () => {
    // Solid far past the reach of the search on every side, and above.
    const isSolid: Solid = (x, y, z) => y < 1 || (y < 40 && Math.abs(x) < 80 && Math.abs(z) < 80);
    const system = systemOn(isSolid);
    const placed = release(system, [0, 1, 0]).map(({ body }) => [...body.pos]);
    // The first is searched for before the physics has pushed anybody sideways.
    system.tick(TICK);
    const [first] = membersOf(system);
    const [fromX, , fromZ] = placed[0]!;
    expect(first!.body.pos[1]).toBeGreaterThan(39);
    expect(Math.hypot(first!.body.pos[0] - fromX!, first!.body.pos[2] - fromZ!)).toBeLessThan(0.5);
  });

  it('keeps every member on the surface where no spot has room to walk away', () => {
    // A lattice of posts closer than any body is wide, far past the reach of the search.
    const isSolid: Solid = (x, y, z) => y < 1 || (y < 3 && x % 2 === 0 && z % 2 === 0);
    const members = released(isSolid, [0, 1, 0]);
    expect(members).toHaveLength(MEMBERS);
    expect(faults(members, isSolid)).toEqual({ inside: 0, hanging: 0 });
  });

  it('asks a member saved before its ground was ready, once, when the save is loaded', () => {
    const unready = systemOn((_x, y) => y < 1, { loaded: () => false });
    release(unready, [0, 1, 0]);
    unready.tick(TICK);
    const reload = (from: CoreActorSystem, isSolid: Solid) => {
      const system = systemOn(isSolid);
      system.restoreState(structuredClone(from.snapshotState()), (id) => registry.actors.get(id));
      settle(system);
      return system;
    };
    const hill: Solid = (_x, y) => y < 5;
    const loaded = reload(unready, hill);
    expect(membersOf(loaded)).toHaveLength(MEMBERS);
    expect(faults(membersOf(loaded), hill)).toEqual({ inside: 0, hanging: 0 });
    // Having been asked, nobody is moved by the next load, whatever has risen round them.
    const again = reload(loaded, (_x, y) => y < 9);
    expect(membersOf(again).filter(({ body }) => body.pos[1] > 7)).toEqual([]);
  });

  it('goes on after a load as it would have, when a member has just lost the ground under it', () => {
    let top = 5;
    const isSolid: Solid = (_x, y) => y < top;
    const running = systemOn(isSolid);
    release(running, [0, 5, 0]);
    running.tick(TICK);
    // The ledge goes between ticks: every member still counts as standing on it.
    top = 1;
    const restored = systemOn(isSolid);
    restored.restoreState(structuredClone(running.snapshotState()), (id) => registry.actors.get(id));
    for (const system of [running, restored]) {
      system.tick(TICK);
    }
    const places = (system: CoreActorSystem) => membersOf(system).map(({ body }) => body.pos);
    expect(places(restored)).toEqual(places(running));
  });

  it('moves one member a step, in store order, and goes on the same after a load', () => {
    const posts = [0, 8];
    const isSolid: Solid = (x, y, z) => y < 1 || (y < 6 && z === 0 && posts.includes(x));
    const running = systemOn(isSolid);
    for (const x of posts) {
      running.addOccupant(humanoid, [x + 0.5, 1, 0.5], [0, 0, -1]);
    }
    const inside = (system: CoreActorSystem) =>
      membersOf(system).map(({ body }) => spawnOverlappingSolidBlock(body.pos, body, isSolid) !== undefined);
    running.tick(TICK);
    expect(inside(running)).toEqual([false, true]);
    const restored = systemOn(isSolid);
    restored.restoreState(structuredClone(running.snapshotState()), (id) => registry.actors.get(id));
    for (const system of [running, restored]) {
      system.tick(TICK);
      expect(inside(system)).toEqual([false, false]);
    }
    const places = (system: CoreActorSystem) => membersOf(system).map(({ body }) => body.pos);
    expect(places(restored)).toEqual(places(running));
  });

  it('moves a member off furniture whose column arrives after the release', () => {
    const block = registry.blockIds.get('concrete')!;
    const piece = [...registry.furniture.values()].find(
      ({ solid, door, shape, vehicle, size }) =>
        solid !== false && !(door || shape || vehicle) && size[0] === 1 && size[2] === 1,
    )!;
    const evaluator = createTerrainEvaluator({
      seed: 11,
      scale,
      blocks: { grass: block, dirt: block, rock: block, sand: block, water: block },
      shape: {
        minHeightMetres: 2,
        maxHeightMetres: 2,
        beachBelowMetres: 0,
        dirtDepthMetres: 1,
        featureSizeMetres: 12,
        octaves: 1,
      },
      site: { kind: 'natural' },
      structures: [],
    });
    const world = new SimulationTerrain(evaluator);
    const floor = (x: number, z: number) =>
      evaluator.groundAt(x * scale.blockSize, z * scale.blockSize) / scale.blockSize;
    const spawns: FurnitureSpawn[] = [];
    const source: ColumnSource = {
      furnitureIn: (cx, cz) => spawns.filter(({ spec }) => toChunk(spec.pos[0]) === cx && toChunk(spec.pos[2]) === cz),
      lootPointsIn: () => [],
      supplySourcesIn: () => [],
      actorsIn: () => [],
    };
    const entities = new BlockEntities(registry);
    let loaded = false;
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
    const center: Vec3 = [320, floor(320, 320), 320];
    const [first] = release(session.actors, center);
    const at = first!.body.pos.map(Math.floor) as Vec3;
    session.actors.tick(TICK);

    spawns.push({ spec: { type: piece.id, pos: at, size: [...piece.size], facing: 'n' }, loot: [] });
    for (let cx = toChunk(at[0]) - 4; cx <= toChunk(at[0]) + 4; cx += 1) {
      for (let cz = toChunk(at[2]) - 4; cz <= toChunk(at[2]) + 4; cz += 1) {
        world.arrive(cx, cz);
        world.cacheColumn(evaluator.generateColumn(cx, cz));
        session.onColumn(cx, cz, source);
      }
    }
    expect(entities.isSolid(...at)).toBe(true);
    loaded = true;
    settle(session.actors);
    expect(faults(membersOf(session.actors), worldSolid(world, registry, entities))).toEqual({
      inside: 0,
      hanging: 0,
    });
    // Beside the piece: physics alone would lift it on top.
    expect(first!.body.pos[1]).toBeLessThan(at[1] + 0.5);
  });
});
