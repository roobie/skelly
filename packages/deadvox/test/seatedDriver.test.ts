import { Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { type CarriedVehicle, driverSeatOf, VehicleParts } from '@skelly/engine/vehicles';
import { type Body, CHUNK, Chunk, makeScale, raycast, stepBody, type Vec3, World } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { createPlayerBody, physicsFor } from './playerFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const registry = baseRegistry();
const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
const { blockSize } = scale;
const SOLID = registry.blocks.findIndex((block) => block.solid);
/** Where the build is placed, on the floor's top. */
const ORIGIN: Vec3 = [8, 1, 8];
/** How far the build is carried from where it is placed, in metres: far past its own length. */
const DRIVEN: Vec3 = [0, 0, -20];
/** Floor chunk columns, first and last on each axis, reaching past where the build is placed and where it is carried. */
const [FIRST_CX, LAST_CX] = [-1, 2];
const [FIRST_CZ, LAST_CZ] = [-4, 2];
/** Frames enough for the session's player and vehicle ticks to run after a change. */
const SETTLE_FRAMES = 30;

/** The first blueprint with a seat a driver takes, so the fixture follows the content rather than naming a build. */
const blueprint = [...registry.vehicleBlueprints.keys()].find((id) => {
  const probe = new Inventory(registry);
  const vehicleId = probe.registerVehicle({ blueprint: id, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' });
  return driverSeatOf(registry, probe.vehicles.get(vehicleId)!) !== undefined;
});

/** A build's boxes in blocks, and the cells they span. */
const extentOf = (boxes: readonly { readonly min: Readonly<Vec3>; readonly max: Readonly<Vec3> }[]) => {
  const min = [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis]!)) / blockSize) as Vec3;
  const max = [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis]!)) / blockSize) as Vec3;
  const cells: Vec3[] = [];
  for (let x = Math.floor(min[0]); x < Math.ceil(max[0]); x++) {
    for (let y = Math.floor(min[1]); y < Math.ceil(max[1]); y++) {
      for (let z = Math.floor(min[2]); z < Math.ceil(max[2]); z++) {
        cells.push([x, y, z]);
      }
    }
  }
  return { min, max, cells };
};

/** The build's extent where it is placed, read before any session exists, so the player can start beside it. */
const placedExtent = () => {
  const probe = new Inventory(registry);
  const id = probe.registerVehicle({
    blueprint: blueprint!,
    placementKey: 'seated.probe',
    origin: ORIGIN,
    facing: 'n',
  });
  return extentOf(new VehicleParts(registry, probe.vehicles, blockSize).boxesOf(id));
};

/** A session on a floor with the build placed, or loaded from `restored` with build `restored.id` in it. */
const fixture = (restored?: { readonly snapshot: Readonly<SaveSnapshot>; readonly id: number }) => {
  if (!blueprint) {
    throw new Error('The fixture content has no build with a driver seat');
  }
  const world = new World();
  for (let cx = FIRST_CX; cx <= LAST_CX; cx++) {
    for (let cz = FIRST_CZ; cz <= LAST_CZ; cz++) {
      const floor = new Chunk(cx, 0, cz);
      for (let x = 0; x < CHUNK; x++) {
        for (let z = 0; z < CHUNK; z++) {
          floor.set(x, 0, z, SOLID);
        }
      }
      world.addChunk(floor);
      world.addChunk(new Chunk(cx, 1, cz));
    }
  }
  const parked = placedExtent();
  // The player starts beside the build's middle, where it takes the wheel.
  const start: Vec3 = [parked.max[0] + 1, 1, (parked.min[2] + parked.max[2]) / 2];
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 3,
    start: 43_200,
    spawn: start,
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    ready: () => true,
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
    ...(restored ? { restore: restored.snapshot } : {}),
  });
  session.sim.paused = false;
  const { vehicles } = session.inventory;
  const id =
    restored?.id ??
    session.inventory.registerVehicle({ blueprint, placementKey: 'seated.driven', origin: ORIGIN, facing: 'n' });
  const parts = new VehicleParts(registry, vehicles, blockSize);
  const run = (frames = SETTLE_FRAMES): void => {
    for (let frame = 0; frame < frames; frame++) {
      session.frame(1 / 60);
    }
  };
  const carry = (moving: boolean): void => {
    const carried: CarriedVehicle = { pose: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: DRIVEN }, moving };
    vehicles.carry(id, carried);
    run();
  };
  /** Cells of the build's extent above the floor that the session's bodies may not enter. */
  const blocked = (cells: readonly Vec3[]): Vec3[] =>
    cells.filter((cell) => cell[1] >= ORIGIN[1] && session.physicalSolid(...cell));
  /** Horizontal distance between two points, in blocks. */
  const near = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[2] - b[2]);
  const snapshot = () => session.snapshot({ worldId: 'seated-fixture', characterId: 'seated-character' });
  return { session, world, id, parts, run, carry, blocked, near, start, parked, snapshot };
};

/**
 * A body the player's size walked along x through `through`, meeting the session's solids and the player's body as
 * another walker meets them; how far past `through` it got.
 */
const walkThrough = (session: ReturnType<typeof createSession>, through: Readonly<Vec3>): number => {
  const walker: Body = createPlayerBody(scale, through[0] - 3, 1, through[2]);
  const physics = { ...physicsFor(scale), obstacles: [session.body] };
  for (let frame = 0; frame < 120; frame++) {
    walker.vel[0] = 4;
    stepBody(walker, 1 / 60, session.physicalSolid, physics);
  }
  return walker.pos[0] - through[0];
};

describe('a driver who takes the wheel and drives off', () => {
  it('rides in the seat, so nothing of the player or the build stays where the wheel was taken', () => {
    const f = fixture();
    expect(f.session.seat.sit(f.id)).toBe('seated');
    f.run();
    f.carry(true);

    expect(f.near(f.session.body.pos, f.start), 'the body left the start').toBeGreaterThan(-DRIVEN[2] / blockSize / 2);
    const moved = extentOf(f.parts.boxesOf(f.id));
    const inside = (axis: 0 | 2): boolean =>
      moved.min[axis] < f.session.body.pos[axis] && f.session.body.pos[axis] < moved.max[axis];
    expect(inside(0) && inside(2), 'the body is in the build where it is carried').toBe(true);
    expect(f.blocked(f.parked.cells), 'cells where the build was placed').toEqual([]);
    expect(walkThrough(f.session, f.start), 'a body walks through the start').toBeGreaterThan(1);
    const across: Vec3 = [1, 0, 0];
    const shot = raycast(
      [f.parked.min[0] - 2, 1.5, f.start[2]],
      across,
      f.start[0] - f.parked.min[0] + 4,
      f.session.physicalSolid,
    );
    expect(shot, 'a shot across where the build stood').toBeUndefined();
  });

  it('stands the build where it stops with the driver aboard', () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    f.carry(true);
    expect(f.blocked(extentOf(f.parts.boxesOf(f.id)).cells), 'while it moves').toEqual([]);

    f.carry(false);

    expect(f.blocked(extentOf(f.parts.boxesOf(f.id)).cells).length, 'once it stops').toBeGreaterThan(0);
    expect(f.session.seat.occupied?.vehicleId).toBe(f.id);
  });

  it('gets the driver out on free floor beside the stopped build', () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    f.carry(true);
    f.carry(false);

    expect(f.session.seat.leave()).toBe('left');
    f.run();

    const { body } = f.session;
    expect(f.session.seat.occupied).toBeUndefined();
    const moved = extentOf(f.parts.boxesOf(f.id));
    const clear = (axis: 0 | 2): boolean =>
      body.pos[axis] + body.halfWidth <= moved.min[axis] || body.pos[axis] - body.halfWidth >= moved.max[axis];
    expect(clear(0) || clear(2), 'beside the build').toBe(true);
    expect(body.pos[1], 'on the floor').toBeCloseTo(1, 3);
    expect(f.near(body.pos, f.start), 'not back at the start').toBeGreaterThan(-DRIVEN[2] / blockSize / 2);
  });

  it('keeps the driver seated when no floor beside the build can be reached', () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    const { min, max } = f.parked;
    for (let x = Math.floor(min[0]) - 3; x < Math.ceil(max[0]) + 3; x++) {
      for (let z = Math.floor(min[2]) - 3; z < Math.ceil(max[2]) + 3; z++) {
        for (let y = 1; y < Math.ceil(max[1]) + 3; y++) {
          f.world.setBlock(x, y, z, SOLID);
        }
      }
    }

    expect(f.session.seat.leave()).toBe('noRoom');
    expect(f.session.seat.occupied?.vehicleId).toBe(f.id);
  });

  it('is seated again in the same build after a save is loaded', async () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    f.run();
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });

    const loaded = fixture({ snapshot: decoded.snapshot, id: f.id });
    loaded.run();

    expect(loaded.session.seat.occupied).toEqual(f.session.seat.occupied);
    expect(loaded.near(loaded.session.body.pos, f.session.body.pos), 'in the seat').toBeCloseTo(0, 3);
  });
});
