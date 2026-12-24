import { type ActorDef, PILE_DISPLAY_KIND, requireDayCycle } from '@skelly/engine/content';
import { seesPlayer } from '@skelly/engine/internal/core/agentPerception.ts';
import { pickInteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import { steppedItemFlight } from '@skelly/engine/internal/core/itemThrow.ts';
import type { BodyShape } from '@skelly/engine/internal/core/physics.ts';
import { boxUnderSlope, RampGround, slopeRays, underSlope } from '@skelly/engine/internal/core/rampGround.ts';
import { type RampRead, slopeRiseAt } from '@skelly/engine/internal/core/rampSurface.ts';
import { simRate } from '@skelly/engine/internal/core/time.ts';
import { MESH_REACH, World } from '@skelly/engine/internal/core/world.ts';
import { Inventory, type PileFloor } from '@skelly/engine/inventory';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import {
  type Body,
  CHUNK,
  clearBodyPoint,
  makeScale,
  type PhysicsParams,
  raycast,
  type SolidAt,
  stepBody,
  type Vec3,
} from '@skelly/engine/world';
import { PileMeshes } from '@skelly/presentation/render';
import { Box3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { createPlayerBody, physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const registry = baseRegistry();
const NOON = dayPhaseAt(requireDayCycle(registry), 12 * 3600);
const SCALE = makeScale(0.5);
const PHYSICS = physicsFor(SCALE);
const FRAME = 1 / 60;
const figure = registry.actors.get('shambler')!;
/**
 * The shambler's figure as an actor that sees the player across the bank by day, chases at a steady walk and could
 * jump a block, so a climb without a jump shows the slope carried it.
 */
const CLIMBER: ActorDef = {
  ...figure,
  chaseMotion: {
    ...figure.chaseMotion!,
    swayDegrees: 0,
    speedMultiplier: { min: 1, max: 1 },
    stumbleChancePerSimSecond: simRate(0),
  },
  agent: { ...figure.agent!, sight: 25, nightSight: 25, sightCone: 60, lightSightScale: 1 },
  eyeHeightMetres: 1.3,
  speed: { ...figure.speed, chaseMetresPerSimSecond: simRate(2.8) },
  canJumpObstacles: true,
  jumpMetresPerSimSecond: simRate(4.7),
};
/** A walk, in blocks per second. */
const WALK = 2.8;

const [AIR, SOFT] = [0, 1];
/** Soft ground eases a one-block rise over as many cells as a ramp reaches. */
const BLOCKS: RampRead['blocks'] = [{ solid: false }, { solid: true, rampLength: MESH_REACH }];
/** A column of flat ground past the bank's slope. */
const PIT_X = MESH_REACH + 4;

/**
 * Soft ground with its top in row `top`, and a one-block bank on it where x < 0, whose slope runs down to
 * x = `MESH_REACH`; no bank at all where `banked` is false.
 */
const bankOn = (top: number, banked = true): World => {
  const world = new World();
  for (let x = -3 * MESH_REACH; x < 3 * MESH_REACH; x++) {
    for (let z = -MESH_REACH; z < MESH_REACH; z++) {
      for (let y = top - 1; y <= (banked && x < 0 ? top + 1 : top); y++) {
        world.setBlock(x, y, z, SOFT);
      }
    }
  }
  return world;
};

/**
 * A bank on ground with its top in row 0. `place` edits the ground once its slopes have been read, so a test also
 * proves the edit reaches them.
 */
const bankedWorld = (place: (world: World) => void = () => undefined) => {
  const world = bankOn(0);
  const ground = new RampGround(world, BLOCKS);
  const isSolid: SolidAt = (x, y, z) => BLOCKS[world.getBlock(x, y, z)]!.solid;
  for (const y of [0, 1]) {
    ground.slopeAt(PIT_X, y, 0);
  }
  place(world);
  const physics: PhysicsParams = { ...PHYSICS, slopes: ground.slopeAt };
  return { world, ground, isSolid, physics };
};

/** The drawn ground's highest point under a body's footprint in row 1, sampled on a fine grid. */
const drawnTop = ({ slopeAt }: RampGround, { pos: [x, , z], halfWidth }: Body): number => {
  let top = 1;
  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 20; j++) {
      const [px, pz] = [x - halfWidth + (i / 10) * halfWidth, z - halfWidth + (j / 10) * halfWidth];
      const cell = slopeAt(Math.floor(px), 1, Math.floor(pz));
      top = Math.max(top, 1 + (cell ? slopeRiseAt(cell, px, pz) : 0));
    }
  }
  return top;
};

const LEDGE_X = 4;
/** Ground that eases no rise, after the blocks of `BLOCKS`. */
const HARD = BLOCKS.length;

/**
 * Hard floor with its top in row 0 and a soft ledge one block over it where x >= `LEDGE_X`, so the ledge's side is a
 * step. On the ledge a bank one block higher where z >= 1 slopes the ledge up toward it.
 */
const ledgeBesideBank = () => {
  const blocks: RampRead['blocks'] = [...BLOCKS, { solid: true }];
  const world = new World();
  for (let x = -MESH_REACH; x < 2 * MESH_REACH; x++) {
    for (let z = -MESH_REACH; z < MESH_REACH; z++) {
      world.setBlock(x, 0, z, HARD);
      for (let y = 1; x >= LEDGE_X && y <= (z >= 1 ? 2 : 1); y++) {
        world.setBlock(x, y, z, SOFT);
      }
    }
  }
  const isSolid: SolidAt = (x, y, z) => blocks[world.getBlock(x, y, z)]!.solid;
  const physics: PhysicsParams = { ...PHYSICS, slopes: new RampGround(world, blocks).slopeAt };
  return { world, isSolid, physics };
};

type Bank = ReturnType<typeof bankedWorld>;

/** Actors by day on a world's ground, which see and chase a still player standing at `player`. */
const chasers = ({ isSolid, physics }: Pick<Bank, 'isSolid' | 'physics'>, player: Vec3) =>
  new ActorSystem({
    player: (): PlayerSense => ({
      pos: player,
      facing: [1, 0, 0],
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: FIXTURE_CHEST_METRES,
      stance: 'standing',
    }),
    isSolid,
    isOpaque: isSolid,
    dayPhase: () => NOON,
    blockSize: SCALE.blockSize,
    physics,
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    hurtPlayer: () => undefined,
  });

/** Lets a standing body come to rest. */
const settle = (body: Body, { isSolid, physics }: Pick<Bank, 'isSolid' | 'physics'>) => {
  body.vel[0] = 0;
  for (let frame = 0; frame < 30; frame++) {
    stepBody(body, FRAME, isSolid, physics);
  }
};

/** Steps a body walking along x at `speed` until `done`, calling `onFrame` after each step, then lets it settle. */
const walk = (
  body: Body,
  bank: Bank,
  { speed, done, onFrame = () => undefined }: { speed: number; done: () => boolean; onFrame?: () => void },
) => {
  for (let frame = 0; frame < 20 * 60 && !done(); frame++) {
    body.vel[0] = speed;
    body.vel[2] = 0;
    stepBody(body, FRAME, bank.isSolid, bank.physics);
    onFrame();
  }
  settle(body, bank);
};

describe('feet on the ramp surface', () => {
  it('counts each ramp pile row once when descending from the upper floor', () => {
    const bank = bankedWorld();
    const body = createPlayerBody(SCALE, -2, 2, 0.5);
    const entries: number[][] = [];
    bank.physics.onGroundEntry = (cell) => entries.push(cell);
    walk(body, bank, { speed: WALK, done: () => body.pos[0] > MESH_REACH + 2 });
    const onSlope = entries.filter(([x]) => bank.ground.slopeAt(x!, 1, 0));
    const crossed = Array.from({ length: MESH_REACH + 2 }, (_, x) => x).filter((x) => bank.ground.slopeAt(x, 1, 0));
    expect(crossed.length).toBeGreaterThan(1);
    expect(onSlope.every(([, y]) => y === 1)).toBe(true);
    expect(onSlope.map(([x]) => x)).toEqual(crossed);
  });

  it('rests a body walked onto a slope at the drawn height mid-slope', () => {
    const bank = bankedWorld();
    const body = createPlayerBody(SCALE, 2 * MESH_REACH, 1, 0.5);
    walk(body, bank, { speed: -WALK, done: () => body.pos[0] <= MESH_REACH / 2 });
    expect(body.onGround).toBe(true);
    expect(body.pos[1]).toBeGreaterThan(1.25);
    expect(body.pos[1]).toBeCloseTo(drawnTop(bank.ground, body), 3);
  });

  it('stands a body on its blocks while the world has no slopes, and on the slope once they are turned on', () => {
    const bank = bankedWorld();
    const midSlope = (): Body => {
      const body = createPlayerBody(SCALE, MESH_REACH / 2, 1.5, 0.5);
      settle(body, bank);
      return body;
    };
    bank.world.ramps.set(false);
    expect(midSlope().pos[1]).toBeCloseTo(1, 3);
    bank.world.ramps.set(true);
    const body = midSlope();
    expect(body.pos[1]).toBeGreaterThan(1.25);
    expect(body.pos[1]).toBeCloseTo(drawnTop(bank.ground, body), 3);
  });

  it('keeps a body grounded on every step as it walks down a slope', () => {
    const banked = bankedWorld();
    // Without a step height, which would take the body down the bank whatever the slopes did.
    const bank = { ...banked, physics: { ...banked.physics, stepHeight: 0 } };
    const body = createPlayerBody(SCALE, -2, 2, 0.5);
    stepBody(body, FRAME, bank.isSolid, bank.physics);
    const airborne: number[] = [];
    walk(body, bank, {
      speed: WALK,
      done: () => body.pos[0] > MESH_REACH + 2,
      onFrame: () => {
        if (!body.onGround) {
          airborne.push(body.pos[0]);
        }
      },
    });
    expect(body.pos[1]).toBeCloseTo(1, 3);
    expect(airborne).toEqual([]);
  });

  it('keeps the edge of a pit the player dug a step, where a blasted pit eases', () => {
    const pitFloor = (dug: boolean) => {
      const bank = bankedWorld((world) => (dug ? world.dig(PIT_X, 0, 0) : world.setBlock(PIT_X, 0, 0, AIR)));
      const body = createPlayerBody(SCALE, PIT_X + 0.5, 0.5, 0.5);
      body.halfWidth = 0.2;
      settle(body, bank);
      return body.pos[1];
    };
    expect(pitFloor(true)).toBeCloseTo(0, 3);
    expect(pitFloor(false)).toBeGreaterThan(0.1);
  });

  it("lets a body fall off a sill lower than one frame's walk, as only a slope carries it down", () => {
    const bank = bankedWorld();
    // A shaped body on a sill a little lower than one frame's walk is above the flat ground beyond the slope.
    const [sillEnd, sill] = [PIT_X + 1, 1.02];
    const floor = (pos: Vec3) => pos[1] < (pos[0] < sillEnd ? sill : 1);
    const shape: BodyShape = {
      overlapsTerrain: floor,
      overlapsTerrainBelow: floor,
      overlapsBox: () => false,
    };
    // Without a step height, which would take the body down the sill whatever the slopes did.
    const physics: PhysicsParams = { ...bank.physics, stepHeight: 0, terrainShapeOf: () => shape };
    const body = createPlayerBody(SCALE, PIT_X, sill + 0.01, 0.5);
    settle(body, { ...bank, physics });
    expect(body.onGround).toBe(true);
    let left: boolean | undefined;
    walk(
      body,
      { ...bank, physics },
      {
        speed: WALK,
        done: () => left !== undefined,
        onFrame: () => {
          if (body.pos[0] >= sillEnd) {
            left = body.onGround;
          }
        },
      },
    );
    expect(left).toBe(false);
  });
});

describe('the ramp surface beyond feet', () => {
  it('rests a dropped item on the slope', () => {
    const { isSolid, ground } = bankedWorld();
    const [x, z] = [MESH_REACH / 2 + 0.5, 0.5];
    const flight = steppedItemFlight({
      from: [x * SCALE.blockSize, 4 * SCALE.blockSize, z * SCALE.blockSize],
      direction: [0, -1, 0],
      distanceMetres: 0.1,
      gravityMetresPerSimSecondSquared: 9.8,
      flightSimSeconds: 1,
      drag: 0,
      blockSize: SCALE.blockSize,
      minY: -8,
      isSolid,
      slopes: ground.slopeAt,
    });
    const surface = 1 + slopeRiseAt(ground.slopeAt(Math.floor(x), 1, Math.floor(z))!, x, z);
    const rest = flight.points.at(-1)![1] / SCALE.blockSize;
    expect(flight.landing).toEqual([Math.floor(x), 1, Math.floor(z)]);
    expect(rest).toBeGreaterThanOrEqual(surface);
    expect(rest - surface).toBeLessThan(0.25);
  });

  it('draws a pile on a slope over it, and picks it there before the slope', () => {
    const { isSolid, ground } = bankedWorld();
    const bundled = [...registry.items.values()].find(
      (def) => def.model === undefined && def.pileDisplay !== PILE_DISPLAY_KIND.scatter,
    )!;
    const inventory = new Inventory(registry);
    const cell: Vec3 = [MESH_REACH / 2, 1, 0];
    expect(inventory.add(inventory.create(bundled.id), { kind: 'pile', pos: cell })).toBe(true);
    const pick = (floor?: PileFloor) =>
      pickInteractionTarget({
        inventory,
        entities: inventory.entities,
        origin: [cell[0] + 0.5, 3, cell[2] + 0.5],
        direction: [0, -1, 0],
        maxDistance: 4,
        blockSize: SCALE.blockSize,
        worldSeed: 1,
        isSolid: slopeRays(isSolid, ground),
        isOpaque: () => false,
        hasModel: () => false,
        ...(floor && { floor }),
      });
    expect(pick()?.kind).toBe('cell');
    expect(pick(ground.pileFloor)?.kind).toBe('item');
    const piles = new PileMeshes(SCALE.blockSize);
    piles.sync(inventory, new Set(), { floor: ground.pileFloor, version: () => ground.restingVersion });
    const drawnBase = new Box3().setFromObject(piles.group).min.y / SCALE.blockSize;
    const slope = ground.slopeAt(cell[0], cell[1], cell[2])!;
    expect(drawnBase).toBeGreaterThanOrEqual(1 + slopeRiseAt(slope, cell[0] + 0.5, cell[2] + 0.5) - 1e-9);
    piles.dispose();
  });

  it('moves the resting ground version only for a change within ramp reach of a pile while slopes are on', () => {
    const { world, ground } = bankedWorld();
    const cell: Vec3 = [MESH_REACH / 2, 1, 0];
    ground.pileFloor(cell, [0, 0], [1, 1]);
    const moves = (change: () => void) => {
      const before = ground.restingVersion;
      change();
      return ground.restingVersion !== before;
    };
    const far = 8 * CHUNK;
    expect(moves(() => world.setBlock(far, 0, 0, SOFT))).toBe(false);
    expect(moves(() => world.setBlock(far, 1, 0, SOFT))).toBe(false);
    expect(moves(() => world.setBlock(cell[0], 1, cell[2] + 2, SOFT))).toBe(true);
    ground.pileFloor(cell, [0, 0], [1, 1]);
    world.ramps.set(false);
    ground.pileFloor(cell, [0, 0], [1, 1]);
    expect(moves(() => world.setBlock(cell[0], 1, cell[2] + 3, SOFT))).toBe(false);
  });

  it('stops following its world once disposed', () => {
    const { world, ground } = bankedWorld();
    const cell: Vec3 = [MESH_REACH / 2, 1, 0];
    ground.pileFloor(cell, [0, 0], [1, 1]);
    ground.dispose();
    const before = ground.restingVersion;
    world.setBlock(cell[0], 1, cell[2] + 2, SOFT);
    world.ramps.set(false);
    expect(ground.restingVersion).toBe(before);
  });

  it('answers a query of a warmed column without reading the terrain for it', () => {
    const { world } = bankedWorld();
    const ground = new RampGround(world, BLOCKS);
    expect(ground.warmColumn(0, 0, [-1, 0])).toBeGreaterThan(0);
    expect(ground.warmColumn(0, 0, [-1, 0])).toBe(0);
    const reads = vi.spyOn(world, 'getChunk');
    expect(ground.slopeAt(MESH_REACH / 2, 1, 0)).toBeDefined();
    expect(reads).not.toHaveBeenCalled();
  });

  it('answers as freshly built ground does after a change across a chunk corner from the slopes that read it', () => {
    /**
     * Makes each change in turn to three cells along z at `x`, `up` rows over ground with its top in row `top`, whose
     * slopes in the chunk beside were read before it.
     */
    const expectFollowed = (
      top: number,
      world: World,
      changes: readonly (readonly [x: number, up: number, block: number])[],
    ) => {
      const slopes = ({ slopeAt }: RampGround) =>
        Array.from({ length: MESH_REACH }, (_, x) => [-1, 0, 1].map((z) => slopeAt(x, top + 1, z)));
      const ground = new RampGround(world, BLOCKS);
      for (const [x, up, block] of changes) {
        const before = slopes(ground);
        for (const z of [-1, 0, 1]) {
          world.setBlock(x, top + up, z, block);
        }
        expect(slopes(ground)).toEqual(slopes(new RampGround(world, BLOCKS)));
        expect(slopes(ground)).not.toEqual(before);
      }
    };
    // The ground's top row is the last of its chunk and the bank ends at a chunk's side, so the bank's blocks lie in
    // the chunks beside and above the ground whose slopes rise to them. Raising the bank changes the highest row a
    // slope reads; cutting it changes the nearest column one reads.
    expectFollowed(-1, bankOn(-1), [
      [-1, 2, SOFT],
      [-1, 1, AIR],
    ]);
    // A block raised on flat ground as far beyond a chunk's side as a ramp reaches lifts the first cells within it. It
    // lands in a chunk that is already there, so only its own cell tells the ground what to build again.
    expectFollowed(0, bankOn(0, false), [[-MESH_REACH, 1, SOFT]]);
  });

  it('meets a level shot or pick on the slope before the bank behind it, on the ground block', () => {
    const { isSolid, ground } = bankedWorld();
    const origin: Vec3 = [2 * MESH_REACH, 1.5, 0.5];
    const hit = raycast(origin, [-1, 0, 0], 3 * MESH_REACH, slopeRays(isSolid, ground))!;
    const at = origin[0] - hit.distance;
    expect(hit.block).toEqual([Math.floor(at), 0, 0]);
    expect(slopeRiseAt(ground.slopeAt(Math.floor(at), 1, 0)!, at, origin[2])).toBeCloseTo(0.5, 6);
  });

  it('keeps a prone player’s muzzle facing uphill above the slope, so the shot leaves from over it', () => {
    const { isSolid, ground, physics } = bankedWorld();
    const body = createPlayerBody(SCALE, MESH_REACH / 2, 2, 0.5);
    settle(body, { isSolid, physics });
    // Held low, up the slope past the body's box, where the ground has risen past it.
    const margin = 0.05;
    const muzzle: Vec3 = [body.pos[0] - body.halfWidth - 1, body.pos[1] + margin, body.pos[2]];
    expect(underSlope(ground.slopeAt, muzzle)).toBe(true);
    expect(clearBodyPoint({ body, point: muzzle, marginBlocks: margin, isSolid })).toEqual(muzzle);
    const cleared = clearBodyPoint({ body, point: muzzle, marginBlocks: margin, isSolid, slopes: ground.slopeAt });
    expect(cleared[0]).toBeLessThan(body.pos[0]);
    expect(
      boxUnderSlope(ground.slopeAt, cleared.map((v) => v - margin) as Vec3, cleared.map((v) => v + margin) as Vec3),
    ).toBe(false);
  });

  it('sees a prone player at the foot of a natural one-block bank', () => {
    const { isSolid, ground, physics } = bankedWorld();
    const sees = (sloped: boolean) => {
      const body = createPlayerBody(SCALE, 0.5, 1, 0.5);
      settle(body, { isSolid, physics: sloped ? physics : PHYSICS });
      const prone: PlayerSense = {
        pos: body.pos,
        facing: [1, 0, 0],
        movement: 'still',
        lit: false,
        lightSeenFrom: 40,
        eyeHeightMetres: 0.3,
        chestHeightMetres: FIXTURE_CHEST_METRES,
        stance: 'prone',
      };
      return seesPlayer({
        def: CLIMBER,
        from: [-MESH_REACH, 2, 0.5],
        facing: [1, 0, 0],
        player: prone,
        dayPhase: NOON.phase,
        sightBlend: NOON.sightBlend,
        blockSize: SCALE.blockSize,
        isSolid: sloped ? slopeRays(isSolid, ground) : isSolid,
        tuning: TEST_SENSE_TUNING,
      });
    };
    expect(sees(false)).toBe(false);
    expect(sees(true)).toBe(true);
  });

  it('walks an actor up a one-block bank on its slope, without jumping', () => {
    const bank = bankedWorld();
    const { ground } = bank;
    const system = chasers(bank, [-2 * MESH_REACH, 2, 0.5]);
    const actor = system.store.get(system.add(CLIMBER, [MESH_REACH + 4, 1, 0.5], [-1, 0, 0]))!;
    let [rising, offSurface] = [0, 0];
    for (let frame = 0; frame < 20 * 60 && actor.body.pos[0] > -2; frame++) {
      system.tick(FRAME);
      rising = Math.max(rising, actor.body.vel[1]);
      if (actor.body.onGround && actor.body.pos[0] - actor.body.halfWidth > 0) {
        offSurface = Math.max(offSurface, Math.abs(actor.body.pos[1] - drawnTop(ground, actor.body)));
      }
    }
    expect(actor.body.pos[0]).toBeLessThanOrEqual(-2);
    expect(actor.body.pos[1]).toBeCloseTo(2, 3);
    expect(rising).toBe(0);
    expect(offSurface).toBeLessThan(0.01);
  });

  it('lets an actor jump onto a ledge under a ceiling only where its head clears it from the slope on the ledge', () => {
    /**
     * An actor's fastest rise while it presses at the ledge, close beside the bank, so the ledge where it would land
     * slopes up most of a block. The ceiling over the ledge is `spare` rows above the lowest that clears a body
     * standing on the ledge's block.
     */
    const risingUnder = (spare: number): number => {
      const { world, isSolid, physics } = ledgeBesideBank();
      const system = chasers({ isSolid, physics }, [2 * MESH_REACH - 2, 2, 0.9]);
      const { body } = system.store.get(system.add(CLIMBER, [LEDGE_X - 0.8, 1, 0.9], [1, 0, 0]))!;
      for (const x of [LEDGE_X, LEDGE_X + 1]) {
        world.setBlock(x, 2 + Math.ceil(body.height) + spare, 0, SOFT);
      }
      let rising = 0;
      for (let frame = 0; frame < 5 * 60; frame++) {
        system.tick(FRAME);
        rising = Math.max(rising, body.vel[1]);
      }
      return rising;
    };
    expect(risingUnder(1)).toBeGreaterThan(0);
    expect(risingUnder(0)).toBe(0);
  });
});
