import { actionText } from '@skelly/engine/input';
import { modelBodyParts } from '@skelly/engine/internal/core/modelMass.ts';
import { bodyOverlapsVehicles } from '@skelly/engine/internal/core/physics.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, type LeaveOutcome } from '@skelly/engine/session';
import { type CarriedVehicle, driverSeatOf, seatDoorOf, VehicleParts } from '@skelly/engine/vehicles';
import {
  BlockEntities,
  type Body,
  bodyOverlapsTerrain,
  CHUNK,
  Chunk,
  makeScale,
  stepBody,
  type Vec3,
  World,
} from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { createPlayerBody, physicsFor, type StanceToggle } from './playerFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const registry = baseRegistry();
const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
const { blockSize } = scale;
const SOLID = registry.blocks.findIndex((block) => block.solid);
/** Where the build is placed, on the floor's top. */
const ORIGIN: Vec3 = [8, 1, 8];
/** How far the build is carried from where it is placed, in metres: far past its own length. */
const DRIVEN: Vec3 = [0, 0, -20];
const UNTURNED = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
/** A turn about the vertical, as a carry's row-major rotation. */
const turned = (radians: number): CarriedVehicle['pose']['rotation'] => {
  const [c, s] = [Math.cos(radians), Math.sin(radians)];
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};
/** Floor chunk columns, first and last on each axis, reaching past where the build is placed and where it is carried. */
const [FIRST_CX, LAST_CX] = [-1, 2];
const [FIRST_CZ, LAST_CZ] = [-4, 2];
/** Frames enough for the session's player and vehicle ticks to run after a change. */
const SETTLE_FRAMES = 30;
/** Simulated seconds enough for a door's handling to finish, opening or shutting. */
const SECONDS_TO_SWING = 3;
/** How far a fixture stretches a part's boxes sideways, in metres. */
const SPREAD = 8;
/** Simulated seconds enough for setting a trap to finish. */
const SECONDS_TO_SET = 10;

/** An inventory to read a build from; its world has a seed, since a load-out's vessels draw their fill from it. */
const probeInventory = (): Inventory => new Inventory(registry, undefined, new BlockEntities(registry, 1));

/** Every blueprint with a seat a driver takes, so the fixture follows the content rather than naming a build. */
const seatedBlueprints = [...registry.vehicleBlueprints.keys()].filter((id) => {
  const probe = probeInventory();
  const vehicleId = probe.registerVehicle({ blueprint: id, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' });
  return driverSeatOf(registry, probe.vehicles.get(vehicleId)!) !== undefined;
});
const [firstSeated] = seatedBlueprints;
/** A build whose driver's seat has a door by it. */
const hasSeatDoor = (blueprint: string): boolean => {
  const probe = probeInventory();
  const vehicle = probe.vehicles.get(
    probe.registerVehicle({ blueprint, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' }),
  )!;
  return seatDoorOf(registry, vehicle, driverSeatOf(registry, vehicle)!.fittingId) !== undefined;
};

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
const placedExtent = (blueprint: string) => {
  const probe = probeInventory();
  const id = probe.registerVehicle({
    blueprint,
    placementKey: 'seated.probe',
    origin: ORIGIN,
    facing: 'n',
  });
  return extentOf(VehicleParts.of(registry, probe.vehicles, blockSize).boxesOf(id));
};

/**
 * A session on a floor with a `blueprint` build placed, or loaded from `restored` with build `restored.id` in it. The
 * player starts at `spawn`, or beside the build's middle.
 */
const fixture = (
  restored?: { readonly snapshot: Readonly<SaveSnapshot>; readonly id: number },
  blueprint: string | undefined = firstSeated,
  spawn?: Vec3,
) => {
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
  const parked = placedExtent(blueprint);
  // The player starts beside the build's middle, where it takes the wheel.
  const start: Vec3 = spawn ?? [parked.max[0] + 1, 1, (parked.min[2] + parked.max[2]) / 2];
  /** The stance key's next press, as the player makes it. */
  let toggle: StanceToggle | undefined;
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
      consumeStanceToggle: () => {
        const pressed = toggle;
        toggle = undefined;
        return pressed;
      },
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
  const parts = VehicleParts.of(registry, vehicles, blockSize);
  const run = (frames = SETTLE_FRAMES): void => {
    for (let frame = 0; frame < frames; frame++) {
      session.frame(1 / 60);
    }
  };
  const carry = (moving: boolean, pose: CarriedVehicle['pose'] = { rotation: UNTURNED, translation: DRIVEN }): void => {
    const carried: CarriedVehicle = { pose, moving };
    vehicles.carry(id, carried);
    run();
  };
  /** Cells of the build's extent above the floor that the session's bodies may not enter. */
  const blocked = (cells: readonly Vec3[]): Vec3[] =>
    cells.filter((cell) => cell[1] >= ORIGIN[1] && session.physicalSolid(...cell));
  /** Horizontal distance between two points, in blocks. */
  const near = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[2] - b[2]);
  const snapshot = () => session.snapshot({ worldId: 'seated-fixture', characterId: 'seated-character' });
  const pressStance = (pressed: StanceToggle): void => {
    toggle = pressed;
  };
  return { session, world, id, parts, run, carry, blocked, near, start, parked, snapshot, pressStance };
};

/** Opens the door by the seated driver's seat, if it has one, and waits for it to swing; the door's outcome. */
const openSeatDoor = (f: ReturnType<typeof fixture>) => {
  const outcome = f.session.seat.door();
  f.run(SECONDS_TO_SWING * 60);
  return outcome;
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
    expect(walkThrough(f.session, f.start), 'a body walks through the start').toBeGreaterThan(1);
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

  describe('gets the driver out wherever a driver plausibly stops', () => {
    /** The pose that turns the placed build by `rotation` about its middle and moves its middle by `by` metres. */
    const stoppedAt = (
      f: ReturnType<typeof fixture>,
      rotation: CarriedVehicle['pose']['rotation'],
      by: Readonly<Vec3>,
    ): CarriedVehicle['pose'] => {
      const middle = [0, 1, 2].map((axis) => ((f.parked.min[axis]! + f.parked.max[axis]!) / 2) * blockSize) as Vec3;
      const r = rotation;
      const turnedMiddle = [0, 1, 2].map(
        (row) => r[row * 3]! * middle[0] + r[row * 3 + 1]! * middle[1] + r[row * 3 + 2]! * middle[2],
      );
      return {
        rotation,
        translation: [0, 1, 2].map((axis) => middle[axis]! + by[axis]! - turnedMiddle[axis]!) as Vec3,
      };
    };
    /**
     * Stops the build at `pose`, opens the door by the seat, gets the driver out and lets the body settle; where it
     * stood and what it stands in.
     */
    const stopAndLeave = (f: ReturnType<typeof fixture>, pose: CarriedVehicle['pose']) => {
      f.session.seat.sit(f.id);
      f.carry(true, pose);
      f.carry(false, pose);
      const door = openSeatDoor(f);
      const outcome = f.session.seat.leave();
      const [x, y, z] = f.session.body.pos;
      f.run();
      return {
        door,
        outcome,
        stood: [x, y, z] as Vec3,
        inSolid:
          bodyOverlapsTerrain(f.session.body, f.session.pointSolids.isSolid) ||
          bodyOverlapsVehicles(f.session.body, f.session.pointSolids.vehicles),
      };
    };
    /** The build's narrower horizontal axis, across it, and the side of it its driver sits on. */
    const acrossOf = (f: ReturnType<typeof fixture>) => {
      const { min, max } = f.parked;
      const axis: 0 | 2 = max[0] - min[0] < max[2] - min[2] ? 0 : 2;
      f.session.seat.sit(f.id);
      f.run(1);
      const side = f.session.body.pos[axis] > (min[axis] + max[axis]) / 2 ? 1 : -1;
      return { axis, side };
    };
    /** Fills the floor up to `top` in every column within `reach` blocks of where the build may stop, in blocks. */
    const raiseFloor = (f: ReturnType<typeof fixture>, top: (x: number, z: number) => number, reach = 6): void => {
      const { min, max } = f.parked;
      for (let x = Math.floor(min[0]) - reach; x < Math.ceil(max[0]) + reach; x++) {
        for (let z = Math.floor(min[2] + DRIVEN[2] / blockSize) - reach; z < Math.ceil(max[2]) + reach; z++) {
          for (let y = 1; y < top(x, z); y++) {
            f.world.setBlock(x, y, z, SOLID);
          }
        }
      }
    };

    /** Walls every cell around the box `gap` blocks out from it, `thickness` blocks deep, as high as the build and more. */
    const wallRing = (
      f: ReturnType<typeof fixture>,
      { min, max }: { min: Readonly<Vec3>; max: Readonly<Vec3> },
      { gap, thickness }: { gap: number; thickness: number },
    ): void => {
      const [x0, x1] = [Math.floor(min[0]) - gap, Math.ceil(max[0]) + gap];
      const [z0, z1] = [Math.floor(min[2]) - gap, Math.ceil(max[2]) + gap];
      for (let x = x0 - thickness; x < x1 + thickness; x++) {
        for (let z = z0 - thickness; z < z1 + thickness; z++) {
          const open = x >= x0 && x < x1 && z >= z0 && z < z1;
          for (let y = 1; !open && y < Math.ceil(max[1]) + 3; y++) {
            f.world.setBlock(x, y, z, SOLID);
          }
        }
      }
    };

    // Every build, because whether the whole blocks its cells round out to trap the driver depends on its shape.
    it('on open floor, stopped between blocks and turned off the axes, from every build', () => {
      expect(seatedBlueprints, 'builds with a driver seat to try').not.toEqual([]);
      const by: Vec3 = [0.13, 0.04, -9.37];
      const refused = seatedBlueprints.flatMap((blueprint) => {
        const f = fixture(undefined, blueprint);
        const { outcome, stood, inSolid } = stopAndLeave(f, stoppedAt(f, turned(0.4), by));
        const onFloor = stood[1] === 1 && !inSolid && f.session.seat.occupied === undefined;
        // Beside where the build stopped, not put back where the wheel was taken.
        const awayFromStart = f.near(stood, f.start) > -by[2] / blockSize / 2;
        return outcome === 'left' && onFloor && awayFromStart ? [] : [{ blueprint, outcome, stood }];
      });

      expect(refused, 'builds the driver did not get out of onto the floor').toEqual([]);
    });

    /**
     * Builds a wall on the build's seat side and the move that stops the build a tenth of a block short of it, too close
     * for a body to stand between; the wall's place across the build, in blocks.
     */
    const wallBeside = (f: ReturnType<typeof fixture>) => {
      const { axis, side } = acrossOf(f);
      const edge = side > 0 ? f.parked.max[axis] : f.parked.min[axis];
      const wall = side > 0 ? Math.ceil(edge) + 1 : Math.floor(edge) - 2;
      const byBlocks = side > 0 ? wall - 0.1 - edge : wall + 1.1 - edge;
      raiseFloor(f, (x, z) => ((axis === 0 ? x : z) === wall ? Math.ceil(f.parked.max[1]) + 2 : 1));
      const by: Vec3 = axis === 0 ? [byBlocks * blockSize, 0.04, -9.37] : [0.13, 0.04, byBlocks * blockSize];
      return { axis, side, wall, by };
    };

    /** Got out where it should, or stayed in the seat because the door by it would not open. */
    const outOrHeldByDoor = (f: ReturnType<typeof fixture>, outcome: LeaveOutcome, outWell: boolean): boolean =>
      outcome === 'left' ? outWell : outcome === 'doorShut' && f.session.seat.occupied?.vehicleId === f.id;

    it('beside a wall on the seat side, out on the far side or held in by a door the wall keeps shut, from every build', () => {
      const tried = seatedBlueprints.map((blueprint) => {
        const f = fixture(undefined, blueprint);
        const { axis, side, wall, by } = wallBeside(f);
        const { outcome, stood, inSolid } = stopAndLeave(f, stoppedAt(f, UNTURNED, by));
        const farSide = Math.sign(stood[axis] - wall) === -side;
        return { blueprint, outcome, stood, well: outOrHeldByDoor(f, outcome, !inSolid && farSide) };
      });

      expect(
        tried.some(({ outcome }) => outcome === 'left'),
        'some build the driver got out of',
      ).toBe(true);
      expect(
        tried.filter(({ well }) => !well),
        'builds the driver got out of into the wall, or was refused for want of room',
      ).toEqual([]);
    });

    it('out through a gap among the build, walled in beyond its bounding boxes, where no convex piece stands', () => {
      const blueprint = seatedBlueprints.find((candidate) => !hasSeatDoor(candidate)) ?? firstSeated!;
      const models = registry.vehicleBlueprints
        .get(blueprint)!
        .fittings.map(({ part }) => registry.models.get(registry.items.get(part)?.model ?? ''))
        .filter((model) => model !== undefined);
      const parts = models.flatMap((model) => Object.values(modelBodyParts(model)));
      const baked = parts.map(({ collisionPieces, collision }) => ({ collisionPieces, collision }));
      const probe = probeInventory();
      const vehicle = probe.vehicles.get(
        probe.registerVehicle({ blueprint, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' }),
      )!;
      const seatModel = registry.models.get(
        registry.items.get(
          vehicle.fittings.find(({ id }) => id === driverSeatOf(registry, vehicle)!.fittingId)!.item.type,
        )?.model ?? '',
      )!;
      try {
        // Every piece gone, and the seat's own boxes stretched far past where anything stands: the bounds cover the
        // whole cabin, which a driver is never fenced in by when the pieces do not.
        for (const part of parts) {
          Object.assign(part, { collisionPieces: [] });
        }
        for (const part of Object.values(modelBodyParts(seatModel))) {
          Object.assign(part, {
            collision: (part.collision ?? []).map((box) => ({
              min: [box.min[0] - SPREAD, box.min[1], box.min[2] - SPREAD],
              max: [box.max[0] + SPREAD, box.max[1], box.max[2] + SPREAD],
            })),
          });
        }
        const f = fixture(undefined, blueprint);
        f.session.seat.sit(f.id);
        f.carry(true);
        f.carry(false);
        const { min, max } = extentOf(f.parts.boxesOf(f.id));
        // The door stands open before the walls go up, since its swing reaches past the bounds.
        openSeatDoor(f);
        wallRing(f, { min, max }, { gap: 0, thickness: 5 });
        const outcome = f.session.seat.leave();
        expect(outcome).toBe('left');
        expect(bodyOverlapsTerrain(f.session.body, f.session.pointSolids.isSolid)).toBe(false);
        expect(bodyOverlapsVehicles(f.session.body, f.session.pointSolids.vehicles)).toBe(false);
        expect(f.session.seat.occupied).toBeUndefined();
      } finally {
        parts.forEach((part, index) => {
          Object.assign(part, baked[index]);
        });
      }
    });

    it('across a slope, tilted with it, or held in by a door the slope keeps shut, from every build', () => {
      const tried = seatedBlueprints.map((blueprint) => {
        const f = fixture(undefined, blueprint);
        const { axis } = acrossOf(f);
        const middle = Math.round((f.parked.min[axis] + f.parked.max[axis]) / 2);
        // Ground falling a block for every two across the build, from four blocks up under its middle.
        raiseFloor(f, (x, z) => 4 - Math.floor(((axis === 0 ? x : z) - middle) / 2));
        const tilt = Math.atan(1 / 2);
        const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
        // Turned about the build's length so the side down the slope is the lower.
        const rotation: CarriedVehicle['pose']['rotation'] =
          axis === 0 ? [c, s, 0, -s, c, 0, 0, 0, 1] : [1, 0, 0, 0, c, -s, 0, s, c];
        // Lifted onto the ground under its middle, and moved off the block grid but not along the slope.
        const { outcome, stood, inSolid } = stopAndLeave(f, stoppedAt(f, rotation, [0.07, 1.6, 0.07]));
        return { blueprint, outcome, stood, well: outOrHeldByDoor(f, outcome, !inSolid) };
      });

      expect(
        tried.some(({ outcome }) => outcome === 'left'),
        'some build the driver got out of',
      ).toBe(true);
      expect(
        tried.filter(({ well }) => !well),
        'builds the driver got out of into the slope, or was refused for want of room',
      ).toEqual([]);
    });
  });

  /**
   * The driver seated in the first build with a door by its seat, the door set opening; each caller asserts a part
   * opened, so a door that never started fails there.
   */
  const openingDoor = (): ReturnType<typeof fixture> => {
    const f = fixture(undefined, seatedBlueprints.find(hasSeatDoor));
    f.session.seat.sit(f.id);
    f.session.seat.door();
    return f;
  };

  it('opens and shuts the door by the seat from the seat', () => {
    const doored = openingDoor();
    const openParts = () =>
      doored.session.inventory.vehicles
        .get(doored.id)!
        .fittings.filter(({ open }) => open)
        .map(({ id }) => id);
    const shut = openParts();
    doored.run(SECONDS_TO_SWING * 60);
    const opened = openParts();

    expect(opened.length, 'one part opened').toBe(shut.length + 1);
    expect(doored.session.seat.door()).toBe('operating');
    doored.run(SECONDS_TO_SWING * 60);
    expect(openParts(), 'and shut again').toEqual(shut);
    expect(doored.session.seat.occupied?.vehicleId, 'still seated').toBe(doored.id);
  });

  it('keeps the driver seated while the door by the seat is shut, and lets them out once it opens', () => {
    const doored = openingDoor();
    doored.run(SECONDS_TO_SWING * 60);
    doored.session.seat.door();
    doored.run(SECONDS_TO_SWING * 60);

    expect(doored.session.seat.leave(), 'with the door shut').toBe('doorShut');
    expect(doored.session.seat.occupied?.vehicleId).toBe(doored.id);
    doored.session.seat.door();
    doored.run(SECONDS_TO_SWING * 60);
    expect(doored.session.seat.leave(), 'with the door open').toBe('left');
  });

  it('carries the driver with the seat when the seat slides', () => {
    // A build whose driver's seat only slides, so the hips move exactly as the seat's own boxes do.
    const slides = (candidate: string): boolean => {
      const probe = probeInventory();
      const vehicle = probe.vehicles.get(
        probe.registerVehicle({ blueprint: candidate, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' }),
      )!;
      const seat = vehicle.fittings.find(({ id }) => id === driverSeatOf(registry, vehicle)!.fittingId)!;
      const model = registry.models.get(registry.items.get(seat.item.type)?.model ?? '');
      const stages = model?.motion?.stages ?? [];
      return stages.length > 0 && stages.every(({ kind }) => kind === 'slide');
    };
    const blueprint = seatedBlueprints.find(slides);
    expect(blueprint, 'a build whose driver seat slides').toBeDefined();
    const f = fixture(undefined, blueprint);
    f.session.seat.sit(f.id);
    f.run();
    const seatId = f.session.seat.occupied!.fittingId;
    const seatAt = (): Readonly<Vec3> =>
      f.parts.partsOf(f.id).find(({ fittingId }) => fittingId === seatId)!.boxes[0]!.min;
    const [seatBefore, bodyBefore] = [seatAt(), [...f.session.body.pos] as Vec3];
    f.session.inventory.vehicles.setOpen(registry, f.id, seatId, true);
    f.run();
    const [seatAfter, bodyAfter] = [seatAt(), f.session.body.pos];

    expect(
      Math.hypot(...[0, 1, 2].map((axis) => seatAfter[axis]! - seatBefore[axis]!)),
      'the seat moved',
    ).toBeGreaterThan(0);
    for (const axis of [0, 1, 2]) {
      expect(bodyAfter[axis]! - bodyBefore[axis]!, `axis ${axis}`).toBeCloseTo(
        (seatAfter[axis]! - seatBefore[axis]!) / blockSize,
        6,
      );
    }
  });

  it('seats a player from outside only through an open door by the seat', () => {
    const f = fixture(undefined, seatedBlueprints.find(hasSeatDoor));
    const vehicle = f.session.inventory.vehicles.get(f.id)!;
    const seat = driverSeatOf(registry, vehicle)!;
    const door = seatDoorOf(registry, vehicle, seat.fittingId)!;

    expect(f.session.seat.enter(f.id, seat.fittingId), 'with the door shut').toBe(
      actionText(registry).vehicleParts.doorShut,
    );
    expect(f.session.seat.occupied).toBeUndefined();
    expect(f.session.operateVehiclePart(f.id, door), 'the door opens from outside').toBeUndefined();
    f.run(SECONDS_TO_SWING * 60);
    expect(f.session.seat.enter(f.id, seat.fittingId), 'with the door open').toBeUndefined();
    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: seat.fittingId });
  });

  it('offers getting in, and seats a player, only within reach of the seat itself', () => {
    // The longest build with a door by its seat, entered from the end of it farthest from the seat.
    const blueprint = seatedBlueprints
      .filter(hasSeatDoor)
      .map((id) => ({ id, extent: placedExtent(id) }))
      .reduce((a, b) => (b.extent.max[2] - b.extent.min[2] > a.extent.max[2] - a.extent.min[2] ? b : a));
    const probe = fixture(undefined, blueprint.id);
    const vehicle = probe.session.inventory.vehicles.get(probe.id)!;
    const seat = driverSeatOf(registry, vehicle)!;
    const seatBox = extentOf(
      probe.parts.partsOf(probe.id).find(({ fittingId }) => fittingId === seat.fittingId)!.boxes,
    );
    const { min, max } = blueprint.extent;
    const seatZ = (seatBox.min[2] + seatBox.max[2]) / 2;
    const farZ = seatZ - min[2] > max[2] - seatZ ? min[2] + 0.5 : max[2] - 0.5;
    const f = fixture(undefined, blueprint.id, [max[0] + 0.5, 1, farZ]);
    expect(f.session.operateVehiclePart(f.id, seatDoorOf(registry, vehicle, seat.fittingId)!)).toBeUndefined();
    f.run(SECONDS_TO_SWING * 60);

    expect(f.session.inventory.canReachVehicle(f.id), 'the build is in reach').toBe(true);
    expect(f.session.seat.offered(f.id, seat.fittingId), 'offered from the far end').toBe(false);
    expect(f.session.seat.enter(f.id, seat.fittingId)).toBe(actionText(registry).common.tooFar);
    expect(f.session.seat.occupied).toBeUndefined();

    const seatX = seatBox.max[0] - min[0] < max[0] - seatBox.min[0] ? min[0] - 0.5 : max[0] + 0.5;
    const near = fixture(undefined, blueprint.id, [seatX, 1, seatZ]);
    expect(near.session.operateVehiclePart(near.id, seatDoorOf(registry, vehicle, seat.fittingId)!)).toBeUndefined();
    near.run(SECONDS_TO_SWING * 60);
    expect(near.session.seat.offered(near.id, seat.fittingId), 'offered beside the seat').toBe(true);
    expect(near.session.seat.enter(near.id, seat.fittingId)).toBeUndefined();
  });

  it('sits a crouched player upright, and keeps them so while seated', () => {
    const upright = fixture();
    upright.session.seat.sit(upright.id);
    upright.run();
    const f = fixture();
    f.pressStance('crouch');
    f.run(SECONDS_TO_SWING * 60);
    const crouched = f.session.body.height;
    f.session.seat.sit(f.id);
    f.pressStance('prone');
    f.run(SECONDS_TO_SWING * 60);

    expect(crouched, 'crouched before sitting').toBeLessThan(upright.session.body.height);
    expect(f.session.body.height).toBe(upright.session.body.height);
  });

  it('springs no ground trap on a seated driver carried over it', () => {
    const f = fixture();
    const trapType = [...registry.items.values()].find((def) => def.trap !== undefined);
    if (!trapType) {
      throw new Error('The fixture content has no trap');
    }
    const trap = f.session.inventory.create(trapType.id);
    expect(f.session.inventory.add(trap, { kind: 'hand', side: 'right' })).toBe(true);
    expect(f.session.survival.use(trap), 'the player sets the trap').toBeUndefined();
    f.run(SECONDS_TO_SET * 60);
    const pile = [...f.session.inventory.piles.values()].find(({ items }) =>
      items.some(({ item }) => item === trap),
    )?.pos;
    if (!pile || trap.trap?.state !== 'armed') {
      throw new Error('The player did not set the trap on the ground');
    }
    f.session.seat.sit(f.id);
    f.run();
    // Carried so the seated body's feet stand in the trap's cell, where a body on foot springs it.
    const feet = f.session.body.pos.map(Math.floor);
    f.carry(true, {
      rotation: UNTURNED,
      translation: [0, 1, 2].map((axis) => (pile[axis]! - feet[axis]!) * blockSize) as Vec3,
    });

    expect(f.session.body.pos.map(Math.floor), 'the driver is over the trap').toEqual([...pile]);
    expect(trap.trap).toEqual({ state: 'armed' });
  });

  it('keeps the driver seated when no floor beside the build can be reached', () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    openSeatDoor(f);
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

  it('is seated again in its build where the build is placed after a save is loaded', async () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    f.carry(true);
    f.carry(false);
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });

    const loaded = fixture({ snapshot: decoded.snapshot, id: f.id });
    loaded.run();

    expect(loaded.session.seat.occupied).toEqual(f.session.seat.occupied);
    // A save keeps no carry, so the body sits where the build is placed, not where it was carried to.
    const { pos } = loaded.session.body;
    const within = (axis: 0 | 2): boolean => f.parked.min[axis] < pos[axis] && pos[axis] < f.parked.max[axis];
    expect(within(0) && within(2), 'in the placed build').toBe(true);
  });
});
