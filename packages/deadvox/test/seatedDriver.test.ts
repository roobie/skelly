import { actionText } from '@skelly/engine/input';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { boxSource, convexPiece } from '@skelly/engine/internal/core/convexQuery.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { hullOf, reachesInto } from '@skelly/engine/internal/core/passageClearance.ts';
import { bodyOverlapsBlock, bodyOverlapsPieces, bodyOverlapsVehicles } from '@skelly/engine/internal/core/physics.ts';
import { settledEyeMetres } from '@skelly/engine/internal/core/playerLookPose.ts';
import { rayBoxDistance } from '@skelly/engine/internal/core/rayBox.ts';
import { vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import { applyPose, boundsOf } from '@skelly/engine/internal/core/vehiclePose.ts';
import {
  buildFramePose,
  livePartBoxes,
  placedFittings,
  vehiclePartHullsAt,
  vehiclePartSweep,
  vehiclePartSwing,
} from '@skelly/engine/internal/core/vehicleProjection.ts';
import { PlayerSeat } from '@skelly/engine/internal/game/playerSeat.ts';
import { seatRefusalText } from '@skelly/engine/internal/game/seatAdmission.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, type LeaveOutcome } from '@skelly/engine/session';
import { ActionMenu } from '@skelly/engine/sim';
import {
  type CarriedVehicle,
  copyVehicleWorkPlacement,
  driverSeatOf,
  type SeatRoute,
  seatRoute,
  VehicleParts,
} from '@skelly/engine/vehicles';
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
import {
  doorwayHintLine,
  vehicleHeldEntries,
  vehiclePartHintLine,
} from '@skelly/presentation/internal/ui/vehicleActions.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { DriveLook, seatedAim } from '@skelly/presentation/vehicles';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { createPlayerBody, physicsFor, type StanceToggle } from './playerFixture.ts';
import {
  BLANK_PANEL,
  INNER_DOOR,
  REFITTED,
  registry,
  SEAT_BUILDS,
  SEAT_DOOR,
  SEAT_DOOR_PARTS,
  SEAT_OBSTACLES,
  shippedBlueprints,
  withDependents,
} from './seatBuildFixtures.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';
import { solidsOver } from './vehicleHullSupport.ts';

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
/** Simulated seconds enough for setting a trap to finish. */
const SECONDS_TO_SET = 10;

/** An inventory to read a build from; its world has a seed, since a load-out's vessels draw their fill from it. */
const probeInventory = (): Inventory => new Inventory(registry, undefined, new BlockEntities(registry, 1));

/** A route with the level direction out from it that a body gets out by first. */
type Way = SeatRoute & { readonly outward: Readonly<Vec3> };

/** The first way in to seat `fittingId` of build `id`, or why it has none. */
const wayTo = (vehicles: Inventory['vehicles'], id: number, fittingId: string): Way | string => {
  const route = seatRoute(registry, vehicles, blockSize, { vehicleId: id, fittingId, way: 0 });
  return typeof route === 'string' ? route : { ...route, outward: route.sides[0]!.outward };
};

/** The route to a shipped build's driver seat as placed, or undefined when it has no driver seat or no way in to it. */
const shippedRoute = (blueprint: string): Way | undefined => {
  const probe = probeInventory();
  const id = probe.registerVehicle({ blueprint, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' });
  const seat = driverSeatOf(registry, probe.vehicles.get(id)!);
  const route = seat && wayTo(probe.vehicles, id, seat.fittingId);
  return typeof route === 'string' ? undefined : route;
};
/**
 * Every shipped blueprint with a way in to its driver's seat, so the fixture follows the content rather than naming a
 * build.
 */
const seatedBlueprints = shippedBlueprints.filter((id) => shippedRoute(id) !== undefined);
const [firstSeated] = seatedBlueprints;

/** The door in the outermost opening of the route to seat `fittingId` of build `id`. */
const doorOf = (vehicles: Inventory['vehicles'], id: number, fittingId: string): string => {
  const route = wayTo(vehicles, id, fittingId);
  const door = typeof route === 'string' ? undefined : route.openings[0]!.closures[0];
  if (door === undefined) {
    throw new Error(`The seat has no door: ${JSON.stringify(route)}`);
  }
  return door;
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

/** The route through the door of build `id`'s driver seat. */
const driverRoute = (vehicles: Inventory['vehicles'], id: number): Way => {
  const route = wayTo(vehicles, id, driverSeatOf(registry, vehicles.get(id)!)!.fittingId);
  if (typeof route === 'string') {
    throw new Error(`The build has no route to its driver's seat: ${route}`);
  }
  return route;
};

/**
 * Builds whose driver is not seated through a hatch in the roof. The cases over every build below walk a driver out of a
 * side door onto the floor beside it, which a hatch is not.
 */
const sideEntryBlueprints = seatedBlueprints.filter((blueprint) => !shippedRoute(blueprint)!.openings[0]!.hatch);

/** The horizontal direction along a route's opening, across the way it is left by. */
const alongOpening = ({ outward }: Way): Vec3 => [outward[2], 0, -outward[0]];

/**
 * Where a body stands on the outer side of the build's driver door, in blocks: `out` blocks out from the opening, and
 * `along` blocks from its middle along it. Read before any session exists, so the player can start there.
 */
const besideDoor = (blueprint: string, out = 1, along = 0): Vec3 => {
  const probe = probeInventory();
  const id = probe.registerVehicle({ blueprint, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' });
  const route = driverRoute(probe.vehicles, id);
  return [0, 1, 2].map((axis) =>
    axis === 1 ? 1 : route.centre[axis]! / blockSize + route.outward[axis]! * out + alongOpening(route)[axis]! * along,
  ) as Vec3;
};

/**
 * A session on a floor with a `blueprint` build placed, or loaded from `restored` with build `restored.id` in it. The
 * player starts at `spawn`, or beside the build's middle.
 */
const fixture = (
  restored?: { readonly snapshot: Readonly<SaveSnapshot>; readonly id: number },
  blueprint: string | undefined = firstSeated,
  spawn?: Vec3,
  absent?: readonly string[],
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
  /** The movement keys the player holds. */
  let steps = IDLE;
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
      intent: () => steps,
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
    session.inventory.registerVehicle(
      { blueprint, placementKey: 'seated.driven', origin: ORIGIN, facing: 'n' },
      absent,
    );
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
  /** Holds the forward key, or lets it go. */
  const walk = (forward: boolean): void => {
    steps = forward ? { ...IDLE, forward: 1 } : IDLE;
  };
  /** Holds the jump key down. */
  const holdJump = (): void => {
    steps = { ...IDLE, jump: true };
  };
  return { session, world, id, parts, run, carry, blocked, near, start, parked, snapshot, pressStance, walk, holdJump };
};

/** A tap on the player's own doorway. */
const workDoor = (f: ReturnType<typeof fixture>) => f.session.seat.door(ownDoorway(f.session));
/** A hold on the player's own doorway. */
const leaveBy = (f: ReturnType<typeof fixture>) => f.session.seat.leave(ownDoorway(f.session));

/** Opens the door of the seated player's own doorway, if it has one, and waits for it to swing; the tap's outcome. */
const openSeatDoor = (f: ReturnType<typeof fixture>) => {
  const outcome = workDoor(f);
  f.run(SECONDS_TO_SWING * 60);
  return outcome;
};

/**
 * A seat across the cab from the occupied one, within reach: its way in faces the other way, as it goes on doing however
 * the build is turned.
 */
const seatAcross = (f: ReturnType<typeof fixture>): string => {
  const { vehicles } = f.session.inventory;
  const own = f.session.seat.occupied!.fittingId;
  const mine = wayTo(vehicles, f.id, own) as Way;
  const found = vehicles.get(f.id)!.fittings.find(({ id }) => {
    const theirs = id === own ? undefined : wayTo(vehicles, f.id, id);
    return (
      typeof theirs === 'object' &&
      mine.facing.reduce((sum, part, axis) => sum + part * theirs.facing[axis]!, 0) < -0.5 &&
      f.session.inventory.canReachVehicle(f.id, id)
    );
  });
  if (!found) {
    throw new Error('The build has no seat across the cab in reach');
  }
  return found.id;
};

/** Fills the ground above the floor from `from` blocks on, counted out along `axis` the way `sign` points. */
const wallOff = (world: World, { axis, sign }: { readonly axis: 0 | 2; readonly sign: number }, from: number) => {
  for (let beyond = from; beyond < from + 8; beyond++) {
    const cell = sign > 0 ? beyond : -beyond - 1;
    for (let across = FIRST_CZ * CHUNK; across < (LAST_CZ + 1) * CHUNK; across++) {
      for (let y = 1; y < 8; y++) {
        world.setBlock(...((axis === 0 ? [cell, y, across] : [across, y, cell]) as Vec3), SOLID);
      }
    }
  }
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

  it('leaves a passage as wide at any angle as at a quarter turn', () => {
    const widths = [0, Math.PI / 4, 2.2].map((yaw) => {
      const f = fixture();
      f.carry(false, { rotation: turned(yaw), translation: DRIVEN });
      return driverRoute(f.session.inventory.vehicles, f.id).sides.map(({ halfSpan }) => halfSpan);
    });

    expect(widths[0], 'sides to measure').not.toEqual([]);
    for (const at of widths.slice(1)) {
      expect(at).toHaveLength(widths[0]!.length);
      for (const [side, halfSpan] of at.entries()) {
        expect(halfSpan).toBeCloseTo(widths[0]![side]!, 9);
      }
    }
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
     * Stops the build at `pose`, opens the driver's own door, gets the driver out and lets the body settle; where it
     * stood and what it stands in.
     */
    const stopAndLeave = (f: ReturnType<typeof fixture>, pose: CarriedVehicle['pose']) => {
      f.session.seat.sit(f.id);
      f.carry(true, pose);
      f.carry(false, pose);
      const door = openSeatDoor(f);
      const route = wayTo(f.session.inventory.vehicles, f.id, f.session.seat.occupied!.fittingId);
      const outcome = leaveBy(f);
      const [x, y, z] = f.session.body.pos;
      f.run();
      return {
        door,
        outcome,
        stood: [x, y, z] as Vec3,
        inSolid:
          bodyOverlapsTerrain(f.session.body, f.session.pointSolids.isSolid) ||
          bodyOverlapsVehicles(f.session.body, f.session.pointSolids.vehicles),
        /** The body stands out from the opening the driver sat behind, not by another side of the build. */
        outsideDoor:
          typeof route !== 'string' &&
          (x * blockSize - route.centre[0]) * route.outward[0] + (z * blockSize - route.centre[2]) * route.outward[2] >
            0,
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

    /** Whether the body's footprint at `feet` reaches into the plan outline of any piece of the build, as it stands. */
    const underOrOver = (f: ReturnType<typeof fixture>, [x, , z]: Readonly<Vec3>): boolean => {
      const { vehicles } = f.session.inventory;
      const frame = buildFramePose(vehicles, blockSize, f.id);
      const { halfWidth, halfDepth = halfWidth } = f.session.body;
      return [...livePartBoxes(registry, vehicles.get(f.id)!, new Map()).values()]
        .flatMap(({ pieces }) => pieces)
        .some(({ vertices }) =>
          reachesInto(
            hullOf(
              vertices.map((vertex): [number, number] => {
                const [worldX, , worldZ] = applyPose(frame, vertex);
                return [worldX / blockSize, worldZ / blockSize];
              }),
            ),
            { min: [x - halfWidth, z - halfDepth], max: [x + halfWidth, z + halfDepth] },
          ),
        );
    };

    // Every build, because whether the whole blocks its cells round out to trap the driver depends on its shape.
    // Two turns off the axes, so the opening faces two different ways in the world.
    it.each([0.4, 2.2])(
      'on open floor, stopped between blocks and turned by %s, out by the door, from every build with a side door',
      (turn) => {
        expect(sideEntryBlueprints, 'builds with a driver seat to try').not.toEqual([]);
        const by: Vec3 = [0.13, 0.04, -9.37];
        const refused = sideEntryBlueprints.flatMap((blueprint) => {
          const f = fixture(undefined, blueprint);
          const { outcome, stood, inSolid, outsideDoor } = stopAndLeave(f, stoppedAt(f, turned(turn), by));
          const onFloor = stood[1] === 1 && !inSolid && f.session.seat.occupied === undefined;
          // Beside where the build stopped, not put back where the wheel was taken.
          const awayFromStart = f.near(stood, f.start) > -by[2] / blockSize / 2;
          return outcome === 'left' && onFloor && awayFromStart && outsideDoor ? [] : [{ blueprint, outcome, stood }];
        });

        expect(refused, 'builds the driver did not get out of onto the floor by the door').toEqual([]);
      },
    );

    // A build perched this far up leaves room for a body beneath parts of it, where only its plan keeps a driver out.
    it('perched above the floor, never out underneath the build, from every build with a side door', () => {
      const left = sideEntryBlueprints.flatMap((blueprint) => {
        const f = fixture(undefined, blueprint);
        const { outcome, stood } = stopAndLeave(f, stoppedAt(f, turned(0.4), [0.13, 0.75, -9.37]));
        return outcome === 'left' ? [{ blueprint, beneath: underOrOver(f, stood) }] : [];
      });

      expect(left, 'builds the driver got out of').not.toEqual([]);
      expect(left.filter(({ beneath }) => beneath)).toEqual([]);
    });

    /**
     * Builds a wall on the build's seat side and the move that stops the build a tenth of a block short of it, too close
     * for a body to stand between; the wall's place across the build, in blocks.
     */
    const wallBeside = (f: ReturnType<typeof fixture>) => {
      const route = driverRoute(f.session.inventory.vehicles, f.id);
      const axis: 0 | 2 = Math.abs(route.outward[0]) > 0.5 ? 0 : 2;
      const side = Math.sign(route.outward[axis]!);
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

    /** The fittings of the build that stand open. */
    const openIds = (f: ReturnType<typeof fixture>): string[] =>
      f.session.inventory.vehicles
        .get(f.id)!
        .fittings.filter(({ open }) => open)
        .map(({ id }) => id);

    it('beside a wall on its door side, stays seated at the wheel, from every build with a side door', () => {
      expect(sideEntryBlueprints, 'builds with a driver seat to try').not.toEqual([]);
      const out = sideEntryBlueprints.flatMap((blueprint) => {
        const f = fixture(undefined, blueprint);
        const { by } = wallBeside(f);
        const { outcome } = stopAndLeave(f, stoppedAt(f, UNTURNED, by));
        return outcome !== 'left' && f.session.seat.occupied?.vehicleId === f.id ? [] : [{ blueprint, outcome }];
      });

      expect(out, 'builds the driver left the seat of').toEqual([]);
    });

    /** The ids of the doors in the ways in to the build's other seats, without the driver's own. */
    const otherDoors = (f: ReturnType<typeof fixture>): string[] => {
      const { vehicles } = f.session.inventory;
      const own = doorOf(vehicles, f.id, f.session.seat.occupied!.fittingId);
      const doors = vehicles.get(f.id)!.fittings.flatMap(({ id, wayIn }) => {
        const route = wayIn && wayTo(vehicles, f.id, id);
        return typeof route === 'object' ? route.openings[0]!.closures.slice(0, 1) : [];
      });
      return [...new Set(doors)].filter((door) => door !== own);
    };

    it('with its own door against a wall and the others open, is refused by it, and gets out from the seat across', () => {
      const f = fixture(undefined, SEAT_BUILDS.twoASide);
      const { axis, side, by } = wallBeside(f);
      f.session.seat.sit(f.id);
      f.carry(false, stoppedAt(f, UNTURNED, by));
      const wheel = f.session.seat.occupied!.fittingId;
      const own = doorOf(f.session.inventory.vehicles, f.id, wheel);
      const across = seatAcross(f);
      const far = doorOf(f.session.inventory.vehicles, f.id, across);
      const others = otherDoors(f);
      expect(others, 'another door to fall back to').toContain(far);
      for (const door of others) {
        f.session.inventory.vehicles.setOpen(registry, f.id, door, true);
      }
      f.run();
      const before = openIds(f);

      expect(leaveBy(f), 'its own door shut').toBe('doorShut');
      openSeatDoor(f);
      expect(openIds(f), 'no door swings, its own being against the wall').toEqual(before);
      expect(before).not.toContain(own);
      expect(f.session.seat.occupied?.fittingId).toBe(wheel);

      expect(f.session.seat.move(f.id, wheel, across)).toBeUndefined();
      expect(leaveBy(f)).toBe('left');
      const middle = (f.parked.min[axis] + f.parked.max[axis]) / 2 + by[axis] / blockSize;
      expect((f.session.body.pos[axis] - middle) * side, 'on the new seat’s side').toBeLessThan(0);
    });

    it('with its own door only shut, is told so and the tap opens that door alone, though another stands open', () => {
      const f = fixture();
      f.session.seat.sit(f.id);
      f.run();
      const others = otherDoors(f);
      expect(others, 'other doors of the build').not.toEqual([]);
      for (const door of others) {
        f.session.inventory.vehicles.setOpen(registry, f.id, door, true);
      }
      f.run();
      const before = openIds(f);

      expect(leaveBy(f)).toBe('doorShut');
      expect(openSeatDoor(f)).toBe('operating');
      const own = doorOf(f.session.inventory.vehicles, f.id, f.session.seat.occupied!.fittingId);
      expect(new Set(openIds(f))).toEqual(new Set([...before, own]));
    });

    /** The pose that turns the build by `rotation`, which leaves it `tall` blocks high, and rests it on the floor. */
    const restedOn = (
      f: ReturnType<typeof fixture>,
      rotation: CarriedVehicle['pose']['rotation'],
      tall: number,
    ): CarriedVehicle['pose'] => {
      const { min, max } = f.parked;
      const by: Vec3 = [0.13, (1 + tall / 2 - (min[1] + max[1]) / 2) * blockSize, -9.37];
      return stoppedAt(f, rotation, by);
    };

    /**
     * The pose that rolls the build about its length by quarter turns and rests it on the floor: one puts the driver's
     * side down, two put it on its roof. The turns are exact, so a door faces exactly up or down.
     */
    const rolled = (f: ReturnType<typeof fixture>, quarters: 1 | 2): CarriedVehicle['pose'] => {
      const { axis, side } = acrossOf(f);
      const { min, max } = f.parked;
      // A quarter turn's sine takes the driver's side down; a half turn has none.
      const towardsDown = axis === 2 ? side : -side;
      const [c, sine] = quarters === 2 ? [-1, 0] : [0, towardsDown];
      // About x when the build's width lies along z, else about z.
      const rotation: CarriedVehicle['pose']['rotation'] =
        axis === 2 ? [1, 0, 0, 0, c!, -sine!, 0, sine!, c!] : [c!, -sine!, 0, sine!, c!, 0, 0, 0, 1];
      return restedOn(f, rotation, quarters === 2 ? max[1] - min[1] : max[axis] - min[axis]);
    };

    // A roof hatch faces up and steps off forwards; either way of tipping the build turns its face level.
    it.each(['onto its nose', 'onto its side'])(
      'tipped %s, gets the driver out of the roof hatch beside the hatch, the way it now faces',
      (tip) => {
        const blueprint = seatedBlueprints.find((id) => {
          const { openings, outward } = shippedRoute(id)!;
          return openings[0]!.hatch && (outward[0] === 0 || outward[2] === 0);
        });
        expect(blueprint, 'a build with a hatch for its driver that steps off along an axis').toBeDefined();
        const f = fixture(undefined, blueprint);
        const [ahead, , side] = driverRoute(f.session.inventory.vehicles, f.id).outward;
        // Where the roof turns to face: the hatch's step-off direction, or across it. The other turns to point down.
        const face: Vec3 = tip === 'onto its nose' ? [ahead, 0, side] : [side, 0, -ahead];
        const up: Vec3 = [0, 1, 0];
        const kept: Vec3 = [face[2], 0, -face[0]];
        const rotation = [0, 1, 2].flatMap((row) =>
          [0, 1, 2].map((column) => face[row]! * up[column]! - up[row]! * face[column]! + kept[row]! * kept[column]!),
        ) as unknown as CarriedVehicle['pose']['rotation'];
        const along = face[0] === 0 ? 2 : 0;
        const { outcome, stood, inSolid } = stopAndLeave(
          f,
          restedOn(f, rotation, f.parked.max[along] - f.parked.min[along]),
        );

        expect(outcome).toBe('left');
        expect([stood[1], inSolid], 'on the floor, clear of everything').toEqual([1, false]);
        const { passage, centre } = driverRoute(f.session.inventory.vehicles, f.id);
        const opening = boundsOf(passage);
        const from = [0, 2].map((axis) => stood[axis]! * blockSize - centre[axis]!);
        expect(from[0]! * face[0] + from[1]! * face[2], 'out the way the hatch faces').toBeGreaterThan(0);
        const acrossAxis = along === 0 ? 2 : 0;
        expect(Math.abs(stood[acrossAxis] * blockSize - centre[acrossAxis]!), 'beside the hatch').toBeLessThanOrEqual(
          (opening.max[acrossAxis]! - opening.min[acrossAxis]!) / 2,
        );
      },
    );

    it('lying on its driver’s door, is held by it and gets out by the door overhead from the seat across', () => {
      const f = fixture(undefined, SEAT_BUILDS.twoASide);
      const pose = rolled(f, 1);
      f.carry(true, pose);
      f.carry(false, pose);
      const wheel = f.session.seat.occupied!.fittingId;
      // Its own door faces straight down, which has no level direction to leave by.
      const down = driverRoute(f.session.inventory.vehicles, f.id);
      expect([down.facing, ...down.sides.map(({ outward }) => outward)].flat().every(Number.isFinite)).toBe(true);
      openSeatDoor(f);
      expect(leaveBy(f)).not.toBe('left');

      expect(f.session.seat.move(f.id, wheel, seatAcross(f))).toBeUndefined();
      expect(openSeatDoor(f)).toBe('operating');
      expect(leaveBy(f)).toBe('left');
      f.run();
      expect(bodyOverlapsVehicles(f.session.body, f.session.pointSolids.vehicles)).toBe(false);
      expect(f.session.body.pos[1], 'on the floor').toBeCloseTo(1, 2);
      expect(bodyOverlapsTerrain(f.session.body, f.session.pointSolids.isSolid)).toBe(false);
    });

    it('across a slope, tilted with it, or held in by a door the slope keeps shut, from every build with a side door', () => {
      const tried = sideEntryBlueprints.map((blueprint) => {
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
    const f = fixture();
    f.session.seat.sit(f.id);
    workDoor(f);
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
    expect(workDoor(doored)).toBe('operating');
    doored.run(SECONDS_TO_SWING * 60);
    expect(openParts(), 'and shut again').toEqual(shut);
    expect(doored.session.seat.occupied?.vehicleId, 'still seated').toBe(doored.id);
  });

  it('keeps the driver seated while the door by the seat is shut, and lets them out once it opens', () => {
    const doored = openingDoor();
    doored.run(SECONDS_TO_SWING * 60);
    workDoor(doored);
    doored.run(SECONDS_TO_SWING * 60);

    expect(leaveBy(doored), 'with the door shut').toBe('doorShut');
    expect(doored.session.seat.occupied?.vehicleId).toBe(doored.id);
    workDoor(doored);
    doored.run(SECONDS_TO_SWING * 60);
    expect(leaveBy(doored), 'with the door open').toBe('left');
  });

  it('lets a driver who has got out shut the door from where they land beside it', () => {
    // A build whose way out lands the body flush against its open door.
    const f = fixture(undefined, 'classic_4x4');
    f.session.seat.sit(f.id);
    const { vehicles } = f.session.inventory;
    const fittingId = doorOf(vehicles, f.id, f.session.seat.occupied!.fittingId);
    openSeatDoor(f);
    expect(leaveBy(f)).toBe('left');
    f.run();
    const onTheWay = vehiclePartSweep(registry, vehicles, blockSize, { vehicleId: f.id, fittingId }).meets(
      (piece, margin) => bodyOverlapsPieces(f.session.body, [piece], blockSize, margin),
    );
    expect(onTheWay, 'a look along the whole way counts the body').toBe(true);

    expect(f.session.operateVehiclePart(f.id, fittingId)).toBeUndefined();
    f.run(SECONDS_TO_SWING * 60);

    expect(vehicles.get(f.id)!.fittings.find(({ id }) => id === fittingId)!.open).not.toBe(true);
  });

  /** A driver of the fire engine, whose nearest way out ends in its door's way, with that door open. */
  const atFireEngineDoor = () => {
    const f = fixture(undefined, 'fire_engine');
    f.session.seat.sit(f.id);
    const { vehicles } = f.session.inventory;
    const fittingId = doorOf(vehicles, f.id, f.session.seat.occupied!.fittingId);
    openSeatDoor(f);
    const shutPieces = () =>
      vehiclePartHullsAt(registry, vehicles, blockSize, { vehicleId: f.id, fittingId, clock: 0 });
    /** Gets out, then shuts the door from where the body landed: what each answered, and whether it shut. */
    const leaveAndShut = () => {
      const left = leaveBy(f);
      f.run();
      const refusal = f.session.operateVehiclePart(f.id, fittingId);
      f.run(SECONDS_TO_SWING * 60);
      const shut = vehicles.get(f.id)!.fittings.find(({ id }) => id === fittingId)!.open !== true;
      return { left, refusal, shut };
    };
    return { f, shutPieces, leaveAndShut };
  };

  it('lands a driver who gets out through a door clear of where it shuts, so it shuts at once', () => {
    const { leaveAndShut } = atFireEngineDoor();

    expect(leaveAndShut()).toEqual({ left: 'left', refusal: undefined, shut: true });
  });

  it('still lets a driver out where the only free ground is in the way of the door', () => {
    const { f, shutPieces, leaveAndShut } = atFireEngineDoor();
    const { outward } = driverRoute(f.session.inventory.vehicles, f.id);
    const axis = Math.abs(outward[0]) > 0.5 ? 0 : 2;
    const sign = Math.sign(outward[axis]!);
    /** How far out the door's outer face is when shut, in blocks, measured outwards. */
    const face = Math.max(
      ...shutPieces().flatMap(({ vertices }) => vertices.map((v) => (sign * v[axis]!) / blockSize)),
    );
    // A wall a little short of a body's width beyond that face, so that no body fits between the two. Walls stand on
    // whole cells, so the build is moved until the place for it is a cell boundary.
    const wanted = face + 2 * f.session.body.halfWidth - 0.01;
    const wall = Math.ceil(wanted);
    const translation: Vec3 = [0, 0, 0];
    translation[axis] = sign * (wall - wanted) * blockSize;
    f.carry(false, { rotation: UNTURNED, translation });
    wallOff(f.world, { axis, sign }, wall);

    expect(leaveAndShut(), 'the door does not shut on the body').toEqual({
      left: 'left',
      refusal: undefined,
      shut: false,
    });
    expect(bodyOverlapsPieces(f.session.body, shutPieces(), blockSize), 'the body stands where the door shuts').toBe(
      true,
    );
  });

  it('keeps the driver seated while the door by the seat opens or shuts, and says why', () => {
    const doored = openingDoor();
    doored.run(10);
    expect(leaveBy(doored), 'while it opens').toBe('doorMoving');
    doored.run(SECONDS_TO_SWING * 60);
    workDoor(doored);
    doored.run(10);

    expect(leaveBy(doored), 'while it shuts').toBe('doorMoving');
    expect(doored.session.seat.occupied?.vehicleId).toBe(doored.id);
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

  /** Why a driver's seat is not admitted, or that it is, or that it is no driver's seat. */
  const causeOf = (f: ReturnType<typeof fixture>, fittingId: string): string => {
    const admission = f.session.seat.admission(f.id, fittingId);
    return admission.kind === 'refused' ? admission.cause : admission.kind;
  };
  /** Whether the door fitting stands open as saved: its operation has finished, one way or the other. */
  const standsOpen = (f: ReturnType<typeof fixture>, door: string): boolean =>
    f.session.inventory.vehicles.get(f.id)!.fittings.find(({ id }) => id === door)!.open === true;
  /** Opens or shuts the door at once, as saved, with no handling to wait for. */
  const setDoor = (f: ReturnType<typeof fixture>, door: string, open: boolean): void =>
    f.session.inventory.vehicles.setOpen(registry, f.id, door, open);

  /**
   * A player standing just outside the driver door of the first build with one that the player can swing open from
   * there and reach the seat from, with the door shut again. Far enough out, or far enough along the opening, that
   * the swing misses the body.
   */
  const outsideDoor = (blueprints: readonly string[] = seatedBlueprints, alongs: readonly number[] = [0]) => {
    for (const blueprint of blueprints) {
      for (const [out, along] of [1, 2, 3, 4].flatMap((far) => alongs.map((aside) => [far, aside] as const))) {
        const f = fixture(undefined, blueprint, besideDoor(blueprint, out, along));
        const vehicle = f.session.inventory.vehicles.get(f.id)!;
        const seat = driverSeatOf(registry, vehicle)!.fittingId;
        const door = doorOf(f.session.inventory.vehicles, f.id, seat);
        const refusal = f.session.operateVehiclePart(f.id, door);
        f.run(SECONDS_TO_SWING * 60);
        const swung = refusal === undefined && standsOpen(f, door);
        if (swung && f.session.inventory.canReachVehicle(f.id, seat)) {
          setDoor(f, door, false);
          return { f, blueprint, out, seat, door };
        }
      }
    }
    throw new Error('The fixture content has no build whose driver seat is in reach from beside its opened door');
  };

  /** The builds whose driver's seat itself opens, as a sliding seat does. */
  const slidingSeatBlueprints = seatedBlueprints.filter((blueprint) => {
    const probe = probeInventory();
    const id = probe.registerVehicle({ blueprint, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' });
    const vehicle = probe.vehicles.get(id)!;
    const seat = driverSeatOf(registry, vehicle)!.fittingId;
    const { type } = vehicle.fittings.find((fitting) => fitting.id === seat)!.item;
    return registry.items.get(type)!.vehicle!.opening !== undefined;
  });

  it('says why a refused seat refuses instead of offering to get in, and the hold still only gets the answer', () => {
    const { f, seat, door } = outsideDoor(slidingSeatBlueprints);
    const { screenText, actionMenu } = claimed(registry.ui, 'interface')!;
    const labels = {
      take: screenText.actionMenu.wield,
      getIn: screenText.vehicle.getIn,
      work: screenText.vehicle.workOn,
      inventory: screenText.vehicle.openInventory,
      blocked: screenText.interaction.blocked,
    };
    const heldFor = (admission: Parameters<typeof vehicleHeldEntries>[0]['admission']) =>
      vehicleHeldEntries({ admission, kit: false }, labels, actionMenu.directions.vehicle);
    const verbs = { open: 'Forward', close: 'Back' };
    const hinted = ({ slides } = { slides: true }) => {
      const admission = f.session.seat.admission(f.id, seat);
      const held = heldFor(admission);
      const opens = slides ? verbs : undefined;
      const { line, refusal } = vehiclePartHintLine({ kit: false, verbs: opens, open: false, held, admission });
      return { line, refusal };
    };

    const reason = seatRefusalText(registry, 'doorShut');
    expect(hinted(), 'refused, the door shut').toEqual({ line: 'operateTap', refusal: reason });
    expect(hinted({ slides: false }), 'a refused seat that does not slide').toEqual({ line: 'work', refusal: reason });
    const held = heldFor(f.session.seat.admission(f.id, seat));
    expect(new ActionMenu().open('vehicle', { uid: f.id }, held)?.id, 'the hold asks to get in').toBe('get_in');
    expect(f.session.seat.enter(f.id, seat), 'the press answers with the line already shown').toBe(reason);
    expect(f.session.seat.occupied).toBeUndefined();
    expect(f.session.queue.jobs, 'no door is set swinging').toHaveLength(0);
    expect(heldFor({ kind: 'noWayIn' }), 'a seat nothing is authored into').toHaveLength(0);
    setDoor(f, door, true);
    expect(hinted(), 'admitted').toEqual({ line: 'operateSeat', refusal: undefined });
  });

  it('keeps the way in through a refit of the seat, its door and the part that holds the opening', () => {
    const f = fixture(undefined, SEAT_BUILDS.refittable, besideDoor(SEAT_BUILDS.refittable, 1));
    const { inventory } = f.session;
    const [seat] = REFITTED as [string, ...string[]];
    const output = { kind: 'pile' as const, pos: [f.start[0], 1, f.start[2]].map(Math.floor) as Vec3 };

    for (const fittingId of REFITTED) {
      const fitted = inventory.vehicles.get(f.id)!.fittings.find(({ id }) => id === fittingId)!;
      const request = { vehicleId: f.id, fittingId, itemUid: fitted.item.uid };
      const placement = copyVehicleWorkPlacement(fitted);
      expect(inventory.vehicleTransfer({ ...request, placement, kind: 'remove', output }), fittingId).toBeUndefined();
      expect(inventory.vehicleTransfer({ ...request, placement, kind: 'install' }), fittingId).toBeUndefined();
      setDoor(f, SEAT_DOOR, false);
      expect(causeOf(f, seat), `door shut after refitting ${fittingId}`).toBe('doorShut');
      setDoor(f, SEAT_DOOR, true);
      expect(causeOf(f, seat), `door open after refitting ${fittingId}`).toBe('admitted');
    }
  });

  it('admits a driver seat only once the door by it has settled open, not while it opens or shuts', () => {
    const { f, seat, door } = outsideDoor();
    const text = actionText(registry).vehicleParts;

    expect(causeOf(f, seat), 'shut').toBe('doorShut');
    expect(f.session.seat.enter(f.id, seat)).toBe(text.doorShut);
    expect(f.session.operateVehiclePart(f.id, door), 'the door opens from outside').toBeUndefined();
    f.run(10);
    expect(standsOpen(f, door), 'the door has not finished opening').toBe(false);
    expect(causeOf(f, seat), 'opening').toBe('doorMoving');
    expect(f.session.seat.enter(f.id, seat)).toBe(text.doorMoving);
    expect(f.session.seat.occupied).toBeUndefined();

    f.run(SECONDS_TO_SWING * 60);
    expect(causeOf(f, seat), 'settled open').toBe('admitted');
    expect(f.session.operateVehiclePart(f.id, door), 'the door shuts from outside').toBeUndefined();
    f.run(10);
    expect(standsOpen(f, door), 'the door has not finished shutting').toBe(true);
    expect(causeOf(f, seat), 'shutting').toBe('doorMoving');
    expect(f.session.seat.enter(f.id, seat)).toBe(text.doorMoving);

    f.run(SECONDS_TO_SWING * 60);
    expect(causeOf(f, seat), 'settled shut').toBe('doorShut');
    setDoor(f, door, true);
    expect(f.session.seat.enter(f.id, seat), 'settled open').toBeUndefined();
    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: seat });
  });

  it('keeps refusing a driver seat after its door is saved open until it has swung clear, as a save loaded mid-swing does', async () => {
    const { f, blueprint, out, seat, door } = outsideDoor();
    expect(f.session.operateVehiclePart(f.id, door)).toBeUndefined();
    for (let frame = 0; !standsOpen(f, door) && frame < SECONDS_TO_SWING * 60; frame++) {
      f.run(1);
    }
    expect(standsOpen(f, door), 'the handling finished').toBe(true);
    expect(causeOf(f, seat), 'swinging when saved').toBe('doorMoving');
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const loaded = fixture({ snapshot: decoded.snapshot, id: f.id }, blueprint, besideDoor(blueprint, out));

    const framesToAdmit = (g: ReturnType<typeof fixture>): number => {
      let frames = 0;
      while (causeOf(g, seat) === 'doorMoving' && frames < SECONDS_TO_SWING * 60) {
        g.run(1);
        frames += 1;
      }
      return frames;
    };
    const [uninterrupted, restored] = [framesToAdmit(f), framesToAdmit(loaded)];

    expect(uninterrupted, 'the swing takes time').toBeGreaterThan(0);
    expect(causeOf(f, seat), 'once the door has swung').toBe('admitted');
    expect(restored).toBe(uninterrupted);
    expect(causeOf(loaded, seat)).toBe('admitted');
  });

  // The every-build cases take their builds from the content, so a build that lost its way in would drop out of them.
  it.each(['hatchback', 'hoist'])(
    'gets a player from outside into the driver’s seat of the %s through its door, and out again',
    (blueprint) => {
      // A cab door is wide enough that its swing needs the player to stand to one side of it.
      const { f, seat, door } = outsideDoor([blueprint], [0, -2, 2]);
      const route = driverRoute(f.session.inventory.vehicles, f.id);
      expect(f.session.operateVehiclePart(f.id, door)).toBeUndefined();
      f.run(SECONDS_TO_SWING * 60);

      expect(f.session.seat.enter(f.id, seat)).toBeUndefined();
      expect(f.session.seat.occupied).toMatchObject({ vehicleId: f.id, fittingId: seat });
      f.run();
      expect(leaveBy(f)).toBe('left');
      f.run();

      expect(f.session.seat.occupied).toBeUndefined();
      const [x, , z] = f.session.body.pos.map((value) => value * blockSize) as Vec3;
      const beyondDoor = (x - route.centre[0]) * route.outward[0] + (z - route.centre[2]) * route.outward[2] > 0;
      expect(beyondDoor, 'stands outside the door').toBe(true);
      expect(bodyOverlapsTerrain(f.session.body, f.session.pointSolids.isSolid)).toBe(false);
      expect(bodyOverlapsVehicles(f.session.body, f.session.pointSolids.vehicles)).toBe(false);
    },
  );

  it('refuses a driver seat while something solid stands in the opening of its door, and admits it once clear', () => {
    const { f, blueprint, seat, door } = outsideDoor();
    setDoor(f, door, true);
    const route = wayTo(f.session.inventory.vehicles, f.id, seat);
    if (typeof route === 'string') {
      throw new Error(`The ${blueprint} build has no route to its seat`);
    }
    const cell = route.centre.map((value) => Math.floor(value / blockSize)) as Vec3;

    expect(causeOf(f, seat), 'with the opening clear').toBe('admitted');
    f.world.setBlock(...cell, SOLID);
    expect(causeOf(f, seat), 'with a block in it').toBe('blocked');
    expect(f.session.seat.enter(f.id, seat)).toBe(actionText(registry).vehicleParts.inTheWay.other);
    f.world.setBlock(...cell, 0);
    expect(causeOf(f, seat), 'with the block gone').toBe('admitted');
  });

  it('refuses a seat to a player a trap holds, and admits them once it lets go', () => {
    const { blueprint, out, seat, door } = outsideDoor();
    // A trap goes down a block ahead, so setting it from a step back leaves it where the seat is in reach from.
    const [x, y, z] = besideDoor(blueprint, out);
    const f = fixture(undefined, blueprint, [x, y, z + 1]);
    setDoor(f, door, true);
    const trapDef = [...registry.items.values()].find((def) => def.trap !== undefined)!;
    const trap = f.session.inventory.create(trapDef.id);
    expect(f.session.inventory.add(trap, { kind: 'hand', side: 'right' })).toBe(true);
    expect(f.session.survival.use(trap), 'the player sets the trap').toBeUndefined();
    f.run(trapDef.trap!.setSimSeconds * 60 + SETTLE_FRAMES);
    f.walk(true);
    for (let frame = 0; frame < 120 && trap.trap?.state !== 'holding'; frame++) {
      f.run(1);
    }
    f.walk(false);
    f.run();
    expect(trap.trap?.state).toBe('holding');
    expect(causeOf(f, seat)).toBe('trapped');
    expect(f.session.seat.enter(f.id, seat)).toBe(actionText(registry).vehicleParts.trapped);
    expect(f.session.seat.occupied).toBeUndefined();

    f.run(trapDef.trap!.holdSimSeconds * 60);

    expect(causeOf(f, seat)).toBe('admitted');
  });

  it('refuses a driver seat to a player on the other side of its door from the one it opens to', () => {
    const { f, blueprint, seat, door } = outsideDoor();
    setDoor(f, door, true);
    expect(causeOf(f, seat), 'outside the door').toBe('admitted');

    const inside = fixture(undefined, blueprint, besideDoor(blueprint, -1));
    setDoor(inside, door, true);
    expect(inside.session.inventory.canReachVehicle(inside.id, seat), 'the seat is in reach').toBe(true);
    expect(causeOf(inside, seat)).toBe('wrongSide');
  });

  it('offers a driver seat only within reach of the seat itself, not of the build', () => {
    // The longest build with a door by its seat, entered from the end of the door farthest from the seat.
    const blueprint = sideEntryBlueprints
      .map((id) => ({ id, extent: placedExtent(id) }))
      .reduce((a, b) => (b.extent.max[2] - b.extent.min[2] > a.extent.max[2] - a.extent.min[2] ? b : a)).id;
    const probe = fixture(undefined, blueprint);
    const vehicle = probe.session.inventory.vehicles.get(probe.id)!;
    const seat = driverSeatOf(registry, vehicle)!.fittingId;
    const door = doorOf(probe.session.inventory.vehicles, probe.id, seat);
    const route = wayTo(probe.session.inventory.vehicles, probe.id, seat);
    if (typeof route === 'string') {
      throw new Error(`The ${blueprint} build has no route to its seat`);
    }
    const lengthwise = Math.abs(alongOpening(route)[0]) > 0.5 ? 0 : 2;
    const { min, max } = placedExtent(blueprint);
    const middle = route.centre[lengthwise]! / blockSize;
    const farEnd =
      middle - min[lengthwise]! > max[lengthwise]! - middle ? min[lengthwise]! + 0.5 : max[lengthwise]! - 0.5;
    const far = fixture(
      undefined,
      blueprint,
      besideDoor(blueprint, 1, (farEnd - middle) * Math.sign(alongOpening(route)[lengthwise]!)),
    );
    setDoor(far, door, true);

    expect(far.session.inventory.canReachVehicle(far.id), 'the build is in reach').toBe(true);
    expect(causeOf(far, seat), 'from the far end').toBe('tooFar');
    expect(far.session.seat.enter(far.id, seat)).toBe(actionText(registry).common.tooFar);
    expect(far.session.seat.occupied).toBeUndefined();

    const near = fixture(undefined, blueprint, besideDoor(blueprint, 1));
    setDoor(near, door, true);
    expect(causeOf(near, seat), 'beside the seat').toBe('admitted');
    expect(near.session.seat.enter(near.id, seat)).toBeUndefined();
  });

  /** The seats of the fixture's build but the driver's, with whether a way in is authored for each. */
  const otherSeats = (f: ReturnType<typeof fixture>) => {
    const vehicle = f.session.inventory.vehicles.get(f.id)!;
    const driver = driverSeatOf(registry, vehicle)!.fittingId;
    return vehicle.fittings.flatMap(({ id, item, wayIn }) =>
      id !== driver && registry.items.get(item.type)?.vehicle?.capabilities.includes('seat')
        ? [{ id, way: (wayIn?.length ?? 0) > 0 }]
        : [],
    );
  };

  it('gets a player into a passenger seat through its own way, without moving the build', () => {
    const probe = fixture(undefined, SEAT_BUILDS.twoASide);
    const seat = otherSeats(probe).find(({ way }) => way)!.id;
    const route = wayTo(probe.session.inventory.vehicles, probe.id, seat);
    if (typeof route === 'string') {
      throw new Error(`No route to the passenger seat: ${route}`);
    }
    const beside = [0, 1, 2].map((axis) =>
      axis === 1 ? 1 : route.centre[axis]! / blockSize + route.outward[axis]!,
    ) as Vec3;
    const f = fixture(undefined, SEAT_BUILDS.twoASide, beside);
    setDoor(f, doorOf(f.session.inventory.vehicles, f.id, seat), true);

    expect(causeOf(f, seat)).toBe('admitted');
    expect(f.session.seat.enter(f.id, seat)).toBeUndefined();
    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: seat });
    f.run();
    expect(f.session.inventory.vehicles.carried(f.id)).toBeUndefined();
  });

  it('takes no passenger seat without a way in as a target', () => {
    const found = seatedBlueprints.flatMap((blueprint) => {
      const f = fixture(undefined, blueprint);
      const closed = otherSeats(f).find(({ way }) => !way);
      return closed ? [{ f, seat: closed.id }] : [];
    })[0]!;
    expect(found, 'a build with a passenger seat no way is authored for').toBeDefined();
    const { f, seat } = found;

    expect(causeOf(f, seat)).toBe('noWayIn');
    expect(f.session.seat.enter(f.id, seat)).toBe(actionText(registry).common.gone);
    expect(f.session.seat.occupied).toBeUndefined();
  });

  /** The build's parts a body enters by that open. */
  const waysIn = (f: ReturnType<typeof fixture>): string[] =>
    f.session.inventory.vehicles
      .get(f.id)!
      .fittings.filter(({ item }) => {
        const role = registry.items.get(item.type)?.vehicle;
        return role?.opening !== undefined && role.capabilities.includes('entry');
      })
      .map(({ id }) => id);
  /** A test-owned build, a player standing where `spawn` says, and the driver's seat. */
  const authoredBuild = (blueprint: string, spawn?: Vec3, absent?: readonly string[]) => {
    const f = fixture(undefined, blueprint, spawn, absent);
    return { f, seat: driverSeatOf(registry, f.session.inventory.vehicles.get(f.id)!)!.fittingId };
  };
  const doorless = () => authoredBuild(SEAT_BUILDS.doored, besideDoor(SEAT_BUILDS.doored, 1), SEAT_DOOR_PARTS);

  it('gets into a driver seat through the doorway its door is gone from, and out by it again', () => {
    const { f, seat } = doorless();

    expect(f.session.seat.enter(f.id, seat)).toBeUndefined();
    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: seat });
    f.run();
    expect(workDoor(f), 'no door to work').toBe('noDoor');
    expect(leaveBy(f)).toBe('left');
    expect(f.session.seat.occupied).toBeUndefined();
  });

  it('asks only for the leaf that is left of a doorway two leaves shut, the other being gone', () => {
    const blueprint = SEAT_BUILDS.pairedLeaves;
    const { f, seat } = authoredBuild(blueprint, besideDoor(blueprint, 1), [INNER_DOOR]);

    expect(causeOf(f, seat)).toBe('doorShut');
    setDoor(f, SEAT_DOOR, true);
    expect(f.session.seat.enter(f.id, seat)).toBeUndefined();
  });

  it('keeps a seated driver no way in is authored for in the seat, and says there is no door', () => {
    const { f, seat } = authoredBuild(SEAT_BUILDS.sealedCab);
    f.session.seat.sit(f.id);
    f.run();
    const blueprint = registry.vehicleBlueprints.get(SEAT_BUILDS.doored)!;
    const step = blueprint.fittings.find(({ id }) => id === seat)!.wayIn![0]![0]!;
    const at = { vehicleId: f.id, seat, ...step };

    expect(f.session.seat.occupied, 'seated').toEqual({ vehicleId: f.id, fittingId: seat });
    expect(f.session.seat.door(at)).toBe('noDoor');
    expect(f.session.seat.leave(at)).toBe('noDoor');
    expect(f.session.seat.occupied, 'still seated').toEqual({ vehicleId: f.id, fittingId: seat });
  });

  it('passes the openings on a way in from the outside in, and opens each from the seat', () => {
    const { f } = authoredBuild(SEAT_BUILDS.twoDoors);
    f.session.seat.sit(f.id);
    f.run();
    const outcome = (): LeaveOutcome => leaveBy(f);
    const operate = (door: string): void => {
      expect(f.session.operateVehiclePart(f.id, door)).toBeUndefined();
      f.run(10);
    };
    const settle = (): void => f.run(SECONDS_TO_SWING * 60);

    operate(INNER_DOOR);
    expect(outcome(), 'the outer door shut, the inner one moving').toBe('doorShut');
    settle();
    setDoor(f, INNER_DOOR, false);
    setDoor(f, SEAT_DOOR, true);
    expect(outcome(), 'the outer door open, the inner one shut').toBe('doorShut');
    expect(f.session.seat.door(ownDoorway(f.session, 0, 1))).toBe('operating');
    f.run(10);
    expect(outcome(), 'the inner door, opened from the seat, still moving').toBe('doorMoving');
    settle();
    expect(standsOpen(f, INNER_DOOR)).toBe(true);
    expect(outcome()).toBe('left');
  });

  it('keeps getting in beside the seat of a build whose doorways are open by design', () => {
    const { f, seat } = authoredBuild(SEAT_BUILDS.openCab, besideDoor(SEAT_BUILDS.openCab, 1));

    expect(waysIn(f)).toEqual([]);
    expect(causeOf(f, seat)).toBe('admitted');
    expect(f.session.seat.enter(f.id, seat)).toBeUndefined();
  });

  it('refuses a driver seat no way in is authored for, though its doors stand, as one with no door', () => {
    const { f, seat } = authoredBuild(SEAT_BUILDS.sealedCab);

    expect(waysIn(f)).toContain(SEAT_DOOR);
    expect(causeOf(f, seat)).toBe('noDoor');
    expect(f.session.seat.enter(f.id, seat)).toBe(actionText(registry).vehicleParts.noDoor);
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

  it('keeps the driver seated while the world beside the build fills the opening', () => {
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

    expect(leaveBy(f)).toBe('blocked');
    expect(f.session.seat.occupied?.vehicleId).toBe(f.id);

    // Carried clear of the blocks, so what was worked out of the build where it stood must not be answered again.
    f.carry(true);
    f.carry(false);
    expect(leaveBy(f)).toBe('left');
  });

  it('keeps the driver seated when the opening is clear but no body can stand beyond it', () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    openSeatDoor(f);
    const route = wayTo(f.session.inventory.vehicles, f.id, f.session.seat.occupied!.fittingId);
    if (typeof route === 'string') {
      throw new Error('The build has no route to its seat');
    }
    const { min, max } = f.parked;
    // Slabs too low to stand under and too deep to stand on, laid over the ground beyond the cells the opening reaches,
    // on the driver's side and, mirrored about the build, on the other.
    const out = Math.abs(route.outward[0]) > 0.5 ? 0 : 2;
    const along = 2 - out;
    const opening = boundsOf(route.passage);
    const lo = opening.min[out]! / blockSize;
    const hi = opening.max[out]! / blockSize;
    const sign = Math.sign(route.outward[out]!);
    const first = sign > 0 ? Math.ceil(hi) : Math.floor(lo) - 1;
    const mirrored = Math.round(min[out]! + max[out]!) - 1;
    const [low, high] = [3, 12];
    for (let step = 0; step < 40; step++) {
      for (let across = -16; across <= 16; across++) {
        for (let y = low; y < high; y++) {
          const cell: Vec3 = [0, y, 0];
          cell[out] = first + sign * step;
          cell[along] = Math.floor(route.centre[along]! / blockSize) + across;
          f.world.setBlock(...cell, SOLID);
          cell[out] = mirrored - cell[out]!;
          f.world.setBlock(...cell, SOLID);
        }
      }
    }

    expect(leaveBy(f)).toBe('noRoom');
    expect(f.session.seat.occupied?.vehicleId).toBe(f.id);
  });

  it('is seated again in its build where it was left, at its angle, after a save is loaded', async () => {
    const f = fixture();
    f.session.seat.sit(f.id);
    const left = { rotation: turned(0.7), translation: DRIVEN };
    f.carry(true, left);
    f.carry(false, left);
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });

    const loaded = fixture({ snapshot: decoded.snapshot, id: f.id });
    loaded.run();

    expect(loaded.session.seat.occupied).toEqual(f.session.seat.occupied);
    expect(loaded.session.body.pos).toEqual(f.session.body.pos);
    // The way in is the build's own and turns with it, so the same door lets the driver out.
    openSeatDoor(loaded);
    expect(leaveBy(loaded)).toBe('left');
  });
});

describe('beside another vehicle, what a driver and a door meet is its drawn shape, not the cells it fills', () => {
  type Fixture = ReturnType<typeof fixture>;
  /** How far off the axes an obstacle stands, so that no face of it lies along a cell boundary. */
  const Skew = 0.5;
  /** A driver seated behind an open door. */
  const seatedByOpenDoor = (): Fixture => {
    const f = fixture(undefined, SEAT_BUILDS.doored);
    if (f.session.seat.sit(f.id) !== 'seated') {
      throw new Error('The driver did not take the wheel');
    }
    f.run();
    openSeatDoor(f);
    return f;
  };
  const outwardOf = (f: Fixture): Readonly<Vec3> => driverRoute(f.session.inventory.vehicles, f.id).outward;
  const along = (direction: Readonly<Vec3>, point: Readonly<Vec3>): number =>
    direction[0] * point[0] + direction[2] * point[2];
  const isOpen = (f: Fixture): boolean =>
    f.session.inventory.vehicles.get(f.id)!.fittings.find(({ id }) => id === SEAT_DOOR)!.open === true;

  /**
   * Parks an obstacle on the floor so that the point of it farthest against `outward` stands `gap` metres beyond
   * `point`, turned `turn` from facing it with its own x axis; the cells it takes.
   */
  const parkBeyond = (
    f: Fixture,
    shape: string,
    { point, outward, gap, turn }: { point: Readonly<Vec3>; outward: Readonly<Vec3>; gap: number; turn: number },
  ): readonly Readonly<Vec3>[] => {
    const { vehicles } = f.session.inventory;
    const id = f.session.inventory.registerVehicle({
      blueprint: shape,
      placementKey: 'seated.obstacle',
      origin: [ORIGIN[0] + 24, ORIGIN[1], ORIGIN[2]],
      facing: 'n',
    });
    const placed = f.parts.hullsOf(id).flatMap(({ vertices }) => vertices);
    const rotation = turned(Math.atan2(-outward[2], outward[0]) + turn);
    const posed = placed.map(
      (vertex) =>
        [0, 1, 2].map(
          (row) =>
            rotation[row * 3]! * vertex[0] + rotation[row * 3 + 1]! * vertex[1] + rotation[row * 3 + 2]! * vertex[2],
        ) as Vec3,
    );
    const [nearest] = posed.toSorted((a, b) => along(outward, a) - along(outward, b));
    vehicles.carry(id, {
      pose: {
        rotation,
        translation: [
          point[0] + outward[0] * gap - nearest![0],
          ORIGIN[1] * blockSize - Math.min(...posed.map((vertex) => vertex[1])),
          point[2] + outward[2] * gap - nearest![2],
        ],
      },
      moving: false,
    });
    f.run(1);
    return VehicleOccupancy.of(registry, vehicles, blockSize).cellsOf(id);
  };

  it.each([
    ['a sloped shape', SEAT_OBSTACLES.sloped, Skew],
    ['a long box that is not square', SEAT_OBSTACLES.long, Math.PI / 2 + Skew],
  ])('gets the driver out beside %s, clear of its drawn shape and inside the cells it fills', (_, shape, turn) => {
    // Where the driver gets out with nothing beside the door, which the obstacle then stands just beyond.
    const alone = seatedByOpenDoor();
    const outward = outwardOf(alone);
    expect(leaveBy(alone)).toBe('left');
    const { pos, halfWidth } = alone.session.body;
    const reach = halfWidth * (Math.abs(outward[0]) + Math.abs(outward[2]));
    const side = [0, 1, 2].map((axis) => (pos[axis]! + outward[axis]! * reach) * blockSize) as Vec3;

    const f = seatedByOpenDoor();
    const cells = parkBeyond(f, shape, { point: side, outward, gap: 0.05, turn });
    expect(leaveBy(f)).toBe('left');

    const { body, pointSolids } = f.session;
    expect(bodyOverlapsVehicles(body, pointSolids.vehicles), 'in a drawn shape').toBe(false);
    expect(bodyOverlapsTerrain(body, pointSolids.isSolid), 'in the floor').toBe(false);
    expect(
      cells.some((cell) => bodyOverlapsBlock(body, [...cell])),
      'in a cell the obstacle fills',
    ).toBe(true);
  });

  it.each([
    ['is refused where the drawn shapes meet', -0.2, false],
    ['opens where only the cells overlapped', 0.05, true],
  ])('a door’s swing against a parked vehicle %s', (_, gap, opens) => {
    const f = fixture(undefined, SEAT_BUILDS.doored);
    expect(f.session.seat.sit(f.id)).toBe('seated');
    f.run();
    const { vehicles } = f.session.inventory;
    const outward = outwardOf(f);
    const swing = { vehicleId: f.id, fittingId: SEAT_DOOR };
    const [outermost] = Array.from({ length: 41 }, (_unused, at) =>
      vehiclePartHullsAt(registry, vehicles, blockSize, { ...swing, clock: at / 40 }),
    )
      .flat()
      .flatMap(({ vertices }) => vertices)
      .toSorted((a, b) => along(outward, b) - along(outward, a));
    const cells = parkBeyond(f, SEAT_OBSTACLES.long, {
      point: outermost!,
      outward,
      gap,
      turn: Math.PI / 2 + Skew,
    });
    const taken = new Set(cells.map((cell) => cell.join()));
    expect(
      vehiclePartSwing(registry, vehicles, blockSize, swing).some((cell) => taken.has(cell.join())),
      'the obstacle fills a cell the door swings through',
    ).toBe(true);

    openSeatDoor(f);

    expect(isOpen(f)).toBe(opens);
  });
});

describe('the footing of a driver getting out', () => {
  /** A driver at the wheel, its doors open, over no terrain at all and one wide piece topped where the floor was. */
  const getOut = (steep: boolean) => {
    const inventory = probeInventory();
    const { vehicles } = inventory;
    const id = inventory.registerVehicle({
      blueprint: firstSeated!,
      placementKey: 'seated.probe',
      origin: ORIGIN,
      facing: 'n',
    });
    for (const { closures } of driverRoute(vehicles, id).openings) {
      for (const closure of closures) {
        vehicles.setOpen(registry, id, closure, true);
      }
    }
    const under = boxSource({ min: [-100, 0, -100], max: [100, ORIGIN[1], 100] });
    const seat = new PlayerSeat({
      registry,
      vehicles,
      blockSize,
      hipHeightMetres: claimed(registry.figures, 'player')!.hipHeightMetres,
      standingEyeMetres: 1.6,
      solid: () => false,
      vehicleBodies: solidsOver([convexPiece(steep ? { ...under, steep: true } : under)]),
      vehicleRays: () => () => false,
      otherBuildOverlaps: () => false,
      operating: () => false,
      swingClocks: () => new Map(),
      stepMetres: 1.5,
    });
    const body = createPlayerBody(scale, ...ORIGIN);
    seat.sit(id, body);
    const { fittingId } = seat.occupied!;
    const [step] = vehicles.get(id)!.fittings.find((fitting) => fitting.id === fittingId)!.wayIn![0]!;
    return seat.leave(body, { vehicleId: id, seat: fittingId, ...step! });
  };

  it('is a piece only where a body could stand on it', () => {
    expect([getOut(false), getOut(true)]).toEqual(['left', 'noRoom']);
  });
});

describe('a seated player who changes seats, in a parked build or a moving one', () => {
  const Here: Vec3 = [0, 0, 0];
  /** Seated at the wheel of the build of four doors, with the door by the wheel open. */
  const atWheel = () => {
    const f = fixture(undefined, SEAT_BUILDS.twoASide);
    f.session.seat.sit(f.id);
    f.run();
    openSeatDoor(f);
    const wheel = f.session.seat.occupied!.fittingId;
    const others = f.session.inventory.vehicles
      .get(f.id)!
      .fittings.filter(
        ({ id, item }) => id !== wheel && registry.items.get(item.type)?.vehicle?.capabilities.includes('seat'),
      )
      .map(({ id }) => id);
    const beside = others.find((id) => f.session.inventory.canReachVehicle(f.id, id))!;
    if (!beside) {
      throw new Error('The build has no seat in reach of its wheel');
    }
    return { f, wheel, beside };
  };

  it('moves to another seat of the build and sits there', () => {
    const { f, wheel, beside } = atWheel();
    const from = [...f.session.body.pos];

    expect(f.session.seat.move(f.id, wheel, beside)).toBeUndefined();

    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: beside });
    expect(f.near(f.session.body.pos, from as Vec3)).toBeGreaterThan(0);
  });

  it.each([
    { why: 'a seat no longer occupied', say: 'gone', ask: { from: 'beside', to: 'wheel' } },
    { why: 'another build', say: 'gone', ask: { from: 'wheel', to: 'beside', build: 'other' } },
    { why: 'a fitting that is no seat', say: 'gone', ask: { from: 'wheel', to: 'door' } },
    { why: 'the seat already occupied', say: 'seated', ask: { from: 'wheel', to: 'wheel' } },
  ] as const)('refuses a move naming $why', ({ say, ask }) => {
    const { f, wheel, beside } = atWheel();
    const { common, vehicleParts } = actionText(registry);
    const fittings = { wheel, beside, door: doorOf(f.session.inventory.vehicles, f.id, wheel) };
    const other = f.session.inventory.registerVehicle({
      blueprint: SEAT_BUILDS.twoASide,
      placementKey: 'seated.other',
      origin: [ORIGIN[0] + 20, ORIGIN[1], ORIGIN[2]],
      facing: 'n',
    });
    const build = 'build' in ask ? other : f.id;

    expect(f.session.seat.move(build, fittings[ask.from], fittings[ask.to])).toBe(
      say === 'gone' ? common.gone : vehicleParts.seated,
    );
    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: wheel });
  });

  it('refuses a move to a seat out of reach', () => {
    const found = seatedBlueprints.flatMap((blueprint) => {
      const f = fixture(undefined, blueprint);
      f.session.seat.sit(f.id);
      f.run();
      const wheel = f.session.seat.occupied!.fittingId;
      const far = f.session.inventory.vehicles
        .get(f.id)!
        .fittings.find(
          ({ id, item }) =>
            registry.items.get(item.type)?.vehicle?.capabilities.includes('seat') &&
            !f.session.inventory.canReachVehicle(f.id, id),
        );
      return far ? [{ f, wheel, far: far.id }] : [];
    })[0]!;
    expect(found, 'a build with a seat out of reach of its wheel').toBeDefined();
    const { f, wheel, far } = found;

    expect(f.session.seat.move(f.id, wheel, far)).toBe(actionText(registry).common.tooFar);
    expect(f.session.seat.occupied?.fittingId).toBe(wheel);
  });

  /** Marks the build as a drive does, moving or come to rest where it stands. */
  const mark = (f: ReturnType<typeof fixture>, moving: boolean): void => {
    f.session.inventory.vehicles.carry(f.id, { pose: { rotation: UNTURNED, translation: Here }, moving });
    f.run(1);
  };

  it('tells a build that was carried from one that was changed, which is what its own frame is kept by', () => {
    const { f } = atWheel();
    const { vehicles } = f.session.inventory;
    const built = (): number => vehicles.builtRevision;
    const before = built();

    mark(f, true);
    mark(f, false);
    expect(built(), 'carried').toBe(before);

    const opened = vehicles.get(f.id)!.fittings.find(({ open }) => open)!.id;
    vehicles.setOpen(registry, f.id, opened, false);
    const changed = built();
    expect(changed, 'changed').toBeGreaterThan(before);

    vehicles.restoreState(registry, vehicles.snapshotState());
    expect(built(), 'restored').toBeGreaterThan(changed);
  });

  it('keeps a driver in a moving build at the wheel, and lets them out once it rests', () => {
    const { f, wheel, beside } = atWheel();
    const { stillMoving } = actionText(registry).vehicleParts;
    mark(f, true);

    expect(leaveBy(f)).toBe('stillMoving');
    expect(f.session.seat.move(f.id, wheel, beside)).toBe(stillMoving);
    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: wheel });

    mark(f, false);
    expect(leaveBy(f)).toBe('left');
  });

  it.each([
    {
      state: 'passed out',
      fell: (f: ReturnType<typeof fixture>) => {
        f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
        f.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
        return f.session.sim.body.actionRefusal;
      },
    },
    {
      state: 'dead',
      fell: (f: ReturnType<typeof fixture>) => {
        f.session.sim.hurt(10_000, 'fixture', true);
        return f.session.sim.dead?.cause;
      },
    },
  ])('moves nobody who is $state, whatever asks', ({ fell }) => {
    const { f, wheel, beside } = atWheel();
    const reason = fell(f);
    expect(reason).toBeDefined();

    expect(f.session.seat.move(f.id, wheel, beside)).toBe(reason);
    expect(f.session.seat.occupied?.fittingId).toBe(wheel);
  });

  it('lets a passenger back to the wheel of a moving build, and keeps them in it either way', () => {
    const { f, wheel, beside } = atWheel();
    expect(f.session.seat.move(f.id, wheel, beside)).toBeUndefined();
    mark(f, true);
    expect(leaveBy(f), 'a passenger, out').toBe('stillMoving');

    expect(f.session.seat.move(f.id, beside, wheel)).toBeUndefined();

    expect(leaveBy(f)).toBe('stillMoving');
  });

  const openParts = (f: ReturnType<typeof fixture>): string[] =>
    f.session.inventory.vehicles
      .get(f.id)!
      .fittings.filter(({ open }) => open)
      .map(({ id }) => id);

  it('drops a door queued from a seat the player has left before the handling is done', () => {
    const { f, beside } = atWheel();
    const open = openParts(f);
    expect(workDoor(f)).toBe('operating');
    expect(f.session.seat.move(f.id, f.session.seat.occupied!.fittingId, beside)).toBeUndefined();
    expect(f.session.queue.jobs, 'the handling still waits').toHaveLength(1);

    f.run(SECONDS_TO_SWING * 60);

    expect(f.session.queue.jobs).toHaveLength(0);
    expect(openParts(f)).toEqual(open);
  });

  it('works no doorway but one of the occupied seat, however it is named', () => {
    const { f, wheel } = atWheel();
    const own = ownDoorway(f.session);
    const vehicle = f.session.inventory.vehicles.get(f.id)!;
    const across = seatAcross(f);
    const [step] = vehicle.fittings.find(({ id }) => id === across)!.wayIn![0]!;

    expect(f.session.seat.door({ vehicleId: f.id, seat: wheel, ...step! }), "another seat's doorway").toBe('noDoor');
    expect(f.session.seat.door({ ...own, seat: across }), 'named from another seat').toBe('noSeat');
    expect(f.session.queue.jobs).toHaveLength(0);
  });

  it('admits nobody into a build that is under way, and admits them again once it rests', () => {
    const probe = fixture(undefined, SEAT_BUILDS.twoASide);
    const driver = driverSeatOf(registry, probe.session.inventory.vehicles.get(probe.id)!)!.fittingId;
    const route = driverRoute(probe.session.inventory.vehicles, probe.id);
    const beside = [0, 1, 2].map((axis) =>
      axis === 1 ? 1 : route.centre[axis]! / blockSize + route.outward[axis]!,
    ) as Vec3;
    const f = fixture(undefined, SEAT_BUILDS.twoASide, beside);
    f.session.inventory.vehicles.setOpen(registry, f.id, doorOf(f.session.inventory.vehicles, f.id, driver), true);
    const { stillMoving } = actionText(registry).vehicleParts;
    mark(f, true);

    expect(f.session.seat.admission(f.id, driver)).toMatchObject({ kind: 'refused', cause: 'stillMoving' });
    expect(f.session.seat.enter(f.id, driver)).toBe(stillMoving);
    expect(f.session.seat.occupied).toBeUndefined();

    mark(f, false);
    expect(f.session.seat.enter(f.id, driver)).toBeUndefined();
  });
});

describe('a seat aimed at from another seat', () => {
  /** Seats no further than this fore or aft of the driver's share the front of its cab. */
  const sameRowMetres = 0.4;
  /** Fractions across a part's box that are aimed at, so a part partly covering a seat does not hide it whole. */
  const fractions = [0.2, 0.5, 0.8];

  /** The build with its player at the wheel, and what each of its seats shows from there. */
  const fromWheel = (blueprint: string) => {
    const f = fixture(undefined, blueprint);
    f.session.seat.sit(f.id);
    f.run();
    const vehicle = f.session.inventory.vehicles.get(f.id)!;
    const boxes = livePartBoxes(registry, vehicle, new Map());
    const wheel = f.session.seat.occupied!.fittingId;
    const { hips } = f.session.seat.place!;
    const { eye, direction: forward } = seatedAim(hips, { yaw: 0, pitch: 0 });
    const seats = vehicle.fittings
      .filter(({ item }) => registry.items.get(item.type)?.vehicle?.capabilities.includes('seat'))
      .map(({ id }) => id);
    const points = (fittingId: string): Vec3[] =>
      (boxes.get(fittingId)?.boxes ?? []).flatMap(({ min, max }) =>
        fractions.flatMap((x) =>
          fractions.flatMap((y) =>
            fractions.map(
              (z) => [x, y, z].map((share, axis) => min[axis]! + (max[axis]! - min[axis]!) * share) as unknown as Vec3,
            ),
          ),
        ),
      );
    /** The seated view turned as far towards `point` as the mouse turns it. */
    const lookTo = (point: Vec3) => {
      const [x, y, z] = point.map((value, axis) => value - eye[axis]!) as unknown as Vec3;
      // One radian a pixel, so the movements are the angles.
      const look = new DriveLook(1);
      look.turn(-Math.atan2(x, z), -Math.atan2(y, Math.hypot(x, z)));
      return seatedAim(hips, look);
    };
    const picks = (aim: ReturnType<typeof lookTo>, seat: string): boolean => {
      const target = f.session.seat.aimed(aim);
      return target?.kind === 'vehicle' && target.fittingId === seat;
    };
    /** How far ahead of the wheel's seat `seat` is. */
    const ahead = (seat: string): number => {
      const [point] = points(seat);
      return point ? forward.reduce((sum, part, axis) => sum + part * (point[axis]! - eye[axis]!), 0) : Number.NaN;
    };
    const front = seats.filter((seat) => seat !== wheel && Math.abs(ahead(seat) - ahead(wheel)) <= sameRowMetres);
    return { f, vehicle, boxes, wheel, seats, front, points, lookTo, picks };
  };

  const builds = shippedBlueprints.filter((blueprint) => {
    const probe = probeInventory();
    const id = probe.registerVehicle({ blueprint, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' });
    return driverSeatOf(registry, probe.vehicles.get(id)!) !== undefined;
  });

  it('is aimed at and moved to from the wheel of every shipped build with another seat beside it', () => {
    const withFront = builds
      .map((blueprint) => ({ blueprint, ...fromWheel(blueprint) }))
      .filter(({ front }) => front.length > 0);
    expect(withFront.length, 'builds with seats beside the wheel').toBeGreaterThan(0);

    const stuck = withFront.filter(({ f, wheel, front, points, lookTo, picks }) => {
      const seat = front.find((other) => points(other).some((point) => picks(lookTo(point), other)));
      return seat === undefined || f.session.seat.move(f.id, wheel, seat) !== undefined;
    });

    expect(stuck.map(({ blueprint }) => blueprint)).toEqual([]);
  });

  it('counts a backrest as its seat by itself, and never the seat looked from', () => {
    const found = builds.flatMap((blueprint) => {
      const at = fromWheel(blueprint);
      // Read from what the parts rest on, not from the mapping under test.
      const backrests = placedFittings(registry, at.vehicle).flatMap(({ id, supportedBy }) => {
        const seat = supportedBy.length === 1 ? at.seats.find((other) => other === supportedBy[0]) : undefined;
        return seat !== undefined && !at.seats.includes(id) ? [{ id, seat }] : [];
      });
      const beside = backrests.find(({ seat }) => at.front.includes(seat));
      const own = backrests.find(({ seat }) => seat === at.wheel);
      return beside && own ? [{ ...at, beside, own }] : [];
    })[0]!;
    expect(found, 'a build with backrests at the wheel and beside it').toBeDefined();
    const { boxes, wheel, beside, own, points, lookTo, picks } = found;
    /** Whether the look passes the seat's cushion by, wherever it ends. */
    const clearOfCushion = ({ eye, direction }: ReturnType<typeof lookTo>): boolean => {
      const cushion = boxes.get(beside.seat)!;
      return [...cushion.boxes, ...cushion.kit].every(
        ({ min, max }) =>
          rayBoxDistance({ origin: eye, direction, low: min, high: max, maxDistance: 100 }) === undefined,
      );
    };
    const backAlone = points(beside.id).map(lookTo).filter(clearOfCushion);

    expect(backAlone.some((aim) => picks(aim, beside.seat))).toBe(true);
    const ownPoints = [...points(wheel), ...points(own.id)];
    expect(ownPoints.length).toBeGreaterThan(0);
    expect(
      ownPoints.some((point) => picks(lookTo(point), wheel)),
      'its own seat and backrest',
    ).toBe(false);
  });
});

describe('the doorways of a seat, worked and left by from it', () => {
  /** Every shipped seat whose content gives it `count` ways in or more, with the openings each way starts at. */
  const seatsWithWays = (count: number) =>
    shippedBlueprints.flatMap((blueprint) => {
      const probe = probeInventory();
      const id = probe.registerVehicle({ blueprint, placementKey: 'seated.probe', origin: ORIGIN, facing: 'n' });
      return probe.vehicles.get(id)!.fittings.flatMap(({ id: seat, wayIn }) => {
        const routes = (wayIn ?? []).map((_, way) =>
          seatRoute(registry, probe.vehicles, blockSize, { vehicleId: id, fittingId: seat, way }),
        );
        return routes.length >= count && routes.every((route) => typeof route !== 'string')
          ? [{ blueprint, seat, routes: routes as SeatRoute[] }]
          : [];
      });
    });

  /** Where a body stands on the floor a block out from the way's outermost opening. */
  const outside = ({ centre, sides }: SeatRoute): Vec3 =>
    [0, 1, 2].map((axis) => (axis === 1 ? 1 : centre[axis]! / blockSize + sides[0]!.outward[axis]!)) as Vec3;

  /** How far the body stands out past the way's outermost opening, in metres. */
  const past = (body: Body, { centre, facing }: SeatRoute): number =>
    (body.pos[0] * blockSize - centre[0]) * facing[0] + (body.pos[2] * blockSize - centre[2]) * facing[2];

  const openIds = (f: ReturnType<typeof fixture>): string[] =>
    f.session.inventory.vehicles
      .get(f.id)!
      .fittings.filter(({ open }) => open)
      .map(({ id }) => id);

  it('gets into a seat with two ways from either side, and out by the one aimed at', () => {
    const found = seatsWithWays(2);
    expect(found, 'shipped seats with two ways in').not.toEqual([]);
    for (const { blueprint, seat, routes } of found) {
      for (const [from, to] of [
        [0, 1],
        [1, 0],
      ] as const) {
        const f = fixture(undefined, blueprint, outside(routes[from]!));
        const door = routes[from]!.openings[0]!.closures[0]!;
        const other = routes[to]!.openings[0]!.closures[0]!;
        f.session.inventory.vehicles.setOpen(registry, f.id, door, true);
        expect(f.session.seat.enter(f.id, seat), `${blueprint} from way ${from}`).toBeUndefined();
        f.run();

        const before = openIds(f);
        expect(f.session.seat.door(ownDoorway(f.session, to))).toBe('operating');
        f.run(SECONDS_TO_SWING * 60);
        expect(new Set(openIds(f)), 'only the door aimed at').toEqual(new Set([...before, other]));

        expect(f.session.seat.leave(ownDoorway(f.session, to))).toBe('left');
        expect(past(f.session.body, routes[to]!), 'out by the way aimed at').toBeGreaterThan(0);
      }
    }
  });

  it('gets into a seat with two ways by either, and out by the other, with the doors of both gone', () => {
    const found = seatsWithWays(2);
    expect(found, 'shipped seats with two ways in').not.toEqual([]);
    for (const { blueprint, seat, routes } of found) {
      const doors = routes.map((route) => route.openings[0]!.closures[0]!);
      const absent = [...withDependents(doors, registry.vehicleBlueprints.get(blueprint)!.fittings)];
      for (const [from, to] of [
        [0, 1],
        [1, 0],
      ] as const) {
        const f = fixture(undefined, blueprint, outside(routes[from]!), absent);
        expect(f.session.seat.enter(f.id, seat), `${blueprint} from way ${from}`).toBeUndefined();
        f.run();

        expect(f.session.seat.leave(ownDoorway(f.session, to))).toBe('left');
        expect(past(f.session.body, routes[to]!), 'out by the way aimed at').toBeGreaterThan(0);
      }
    }
  });

  /** A driver at the wheel of the build whose doorway two leaves shut, after `before` has been done from outside. */
  const atPairedLeaves = (before?: (f: ReturnType<typeof fixture>, second: string) => void) => {
    const f = fixture(undefined, SEAT_BUILDS.pairedLeaves);
    const pair = driverRoute(f.session.inventory.vehicles, f.id).openings[0]!.closures;
    if (pair.length !== 2) {
      throw new Error('The fixture build no longer shuts its doorway with two leaves');
    }
    before?.(f, pair[1]!);
    if (f.session.seat.sit(f.id) !== 'seated') {
      throw new Error('The fixture could not seat the driver');
    }
    f.run();
    return { f, pair };
  };

  it('opens what is still shut of a doorway two leaves close, then shuts both', () => {
    const { id: build, fittings } = registry.vehicleBlueprints.get(SEAT_BUILDS.pairedLeaves)!;
    const used = new Set([build, BLANK_PANEL, ...fittings.map(({ part }) => part)]);
    const invalid = vehicleContentIssues(registry).filter(({ id }) => used.has(id));
    expect(invalid, 'the fixture is a build of parts content could ship').toEqual([]);
    const { f, pair } = atPairedLeaves();
    f.session.inventory.vehicles.setOpen(registry, f.id, pair[0]!, true);
    f.run();

    openSeatDoor(f);
    expect(new Set(openIds(f))).toEqual(new Set(pair));
    openSeatDoor(f);
    expect(openIds(f)).toEqual([]);
  });

  it('outlines a doorway with its leaf where it swings, in the frame of the car wherever that is', () => {
    // One leaf, so that nothing but its swing can show an outline between shut and open.
    const singleLeaf = seatedBlueprints.find((id) => shippedRoute(id)!.openings[0]!.closures.length === 1);
    expect(singleLeaf, "a shipped driver's seat with one door").toBeDefined();
    const f = fixture(undefined, singleLeaf);
    f.session.seat.sit(f.id);
    f.run();
    const outline = () => f.session.seat.outline(ownDoorway(f.session));
    const shut = outline();

    expect(workDoor(f)).toBe('operating');
    const seen = Array.from({ length: SECONDS_TO_SWING * 60 }, () => {
      f.run(1);
      return JSON.stringify(outline());
    });
    const open = outline();
    f.carry(true);

    const between = seen.filter((each) => each !== JSON.stringify(shut) && each !== JSON.stringify(open));
    expect(between.length, 'outlined with a leaf partway, not only shut or open').toBeGreaterThan(0);
    expect(open, 'and where it ends').not.toEqual(shut);
    expect(outline(), 'the car moved, and its own frame with it').toEqual(open);
  });

  /** Which line the prompt shows on the player's own doorway. */
  const hintedLine = (f: ReturnType<typeof fixture>): string | undefined => {
    const doorway = f.session.seat.doorway(ownDoorway(f.session));
    const leaves = doorway?.closures.map((closure) => ({
      closure,
      open: openIds(f).includes(closure),
      verbs: { open: 'Open', close: 'Close' },
    }));
    return doorway && leaves && doorwayHintLine({ ...doorway, leaves })?.line;
  };

  it('names no way out of a car under way: an open door is prompted for its tap alone, a bare side not at all', () => {
    const hints = (blueprint: string) => {
      const f = fixture(undefined, blueprint);
      f.session.seat.sit(f.id);
      f.run();
      openSeatDoor(f);
      const standing = hintedLine(f);
      f.carry(true);
      return [standing, hintedLine(f)];
    };

    expect(hints(SEAT_BUILDS.twoASide)).toEqual(['doorwayOpen', 'doorwayShut']);
    expect(hints(SEAT_BUILDS.openCab)).toEqual(['doorwayBare', undefined]);
  });

  it('refuses a tap, and prompts for none, until the last leaf has come to rest, so a pair never ends half open', () => {
    const { f, pair } = atPairedLeaves();
    const [first, second] = pair as [string, string];
    const { vehicles } = f.session.inventory;
    vehicles.setOpen(registry, f.id, first, true);
    f.run();
    expect(hintedLine(f), 'one leaf open, one shut').toBe('doorwayShut');

    expect(workDoor(f)).toBe('operating');
    const opened = () => openIds(f).includes(second);
    const atRest = () => opened() && !vehicles.swingingAt(f.id, second, f.session.sim.time);
    const seen = { handled: new Set<unknown>(), swinging: new Set<unknown>() };
    for (let frame = 0; !atRest() && frame < SECONDS_TO_SWING * 60; frame++) {
      seen[opened() ? 'swinging' : 'handled'].add(workDoor(f)).add(hintedLine(f));
      f.run(1);
    }

    const refused = new Set(['doorMoving']);
    expect(seen, 'before the second leaf is saved open, and while it swings').toEqual({
      handled: refused,
      swinging: refused,
    });
    expect(new Set(openIds(f))).toEqual(new Set(pair));
    expect(hintedLine(f), 'at rest').toBe('doorwayOpen');
    expect(workDoor(f), 'at rest').toBe('operating');
  });

  it('queues neither leaf when the second is refused', () => {
    const { f } = atPairedLeaves((onFoot, second) => {
      const { inventory, crafting, sim } = onFoot.session;
      const fitted = inventory.vehicles.get(onFoot.id)!.fittings.find(({ id }) => id === second)!;
      const site = { id: second, ...copyVehicleWorkPlacement(fitted) };
      const target = { kind: 'vehicle', vehicleId: onFoot.id, site } as const;
      crafting.servicePart({ target, operation: 'remove' });
      sim.actions.stop();
    });
    const { work } = f.session.inventory.vehicles.get(f.id)!;

    expect(work, 'the removal of the second leaf is begun').toBeDefined();
    expect(workDoor(f)).toEqual({ refusal: coreMessage(registry, 'inWork') });
    f.run(SECONDS_TO_SWING * 60);

    expect(openIds(f)).toEqual([]);
  });

  it('offers no way through a doorway once a part that cannot open stands where a leaf shut it', () => {
    const { f } = atPairedLeaves((onFoot, second) => {
      const { inventory } = onFoot.session;
      const fitted = inventory.vehicles.get(onFoot.id)!.fittings.find(({ id }) => id === second)!;
      const request = { vehicleId: onFoot.id, fittingId: second, placement: copyVehicleWorkPlacement(fitted) };
      const [x, y, z] = onFoot.session.body.pos.map(Math.floor) as Vec3;
      const output = { kind: 'pile', pos: [x, y, z] as Vec3 } as const;
      inventory.vehicleTransfer({ ...request, itemUid: fitted.item.uid, kind: 'remove', output });
      const panel = inventory.create(BLANK_PANEL);
      // The door just taken off fills its cell, so the panel waits in the one beside it.
      inventory.add(panel, { kind: 'pile', pos: [x, y, z + 1] });
      inventory.vehicleTransfer({ ...request, itemUid: panel.uid, kind: 'install' });
    });
    const doorway = ownDoorway(f.session);
    const { fittings } = f.session.inventory.vehicles.get(f.id)!;

    expect(
      fittings.map(({ item }) => item.type),
      'the panel stands where the leaf was',
    ).toContain(BLANK_PANEL);
    expect(f.session.seat.doorway(doorway), 'nothing to prompt for').toBeUndefined();
    expect(workDoor(f)).toBe('noDoor');
    expect(leaveBy(f)).toBe('noDoor');
  });

  /**
   * What getting into the seat under a way's open hatch answers a player on the floor in front of the hull, `side`
   * blocks across it from the hatch.
   */
  const atHatch = (
    { blueprint, seat, routes }: ReturnType<typeof seatsWithWays>[number],
    side: number,
    crouched: boolean,
  ) => {
    const route = routes[0]!;
    const x = route.centre[0]! / blockSize + side;
    const f = fixture(undefined, blueprint, [x, 1, placedExtent(blueprint).min[2] - 1]);
    f.session.inventory.vehicles.setOpen(registry, f.id, route.openings[0]!.closures[0]!, true);
    if (crouched) {
      f.pressStance('crouch');
    }
    f.run();
    const admission = f.session.seat.admission(f.id, seat);
    return {
      inReach: f.session.inventory.canReachVehicle(f.id, seat),
      answer: admission.kind === 'refused' ? admission.cause : admission.kind,
    };
  };

  it('judges a roof hatch from the eyes, from the floor: admits either side of one below them, neither of one above', () => {
    const eye = blockSize + settledEyeMetres(claimed(registry.figures, 'player')!, registry.models, 'standing');
    const hatches = seatsWithWays(1).filter(({ routes }) => routes[0]!.openings[0]!.hatch);
    const below = hatches.find(({ routes }) => routes[0]!.centre[1] < eye);
    const above = hatches.find(({ routes }) => routes[0]!.centre[1] > eye);
    expect([below, above], 'a shipped hatch on each side of a standing eye').not.toContain(undefined);

    for (const [hatch, expected] of [
      [below!, 'admitted'],
      [above!, 'wrongSide'],
    ] as const) {
      for (const side of [-1.5, 1.5]) {
        for (const crouched of [false, true]) {
          const where = `${hatch.blueprint}, ${side} blocks across, ${crouched ? 'crouched' : 'standing'}`;
          expect(atHatch(hatch, side, crouched), where).toEqual({ inReach: true, answer: expected });
        }
      }
    }
  });

  it('does nothing for a press naming a seat left, a doorway of another seat or another build', () => {
    /** A build with a driver seat and another seat whose doorway the driver seat does not have. */
    const [{ blueprint, other }] = sideEntryBlueprints.flatMap((each) => {
      const probe = probeInventory();
      const id = probe.registerVehicle({
        blueprint: each,
        placementKey: 'seated.probe',
        origin: ORIGIN,
        facing: 'n',
      });
      const { fittings } = probe.vehicles.get(id)!;
      const wheel = driverSeatOf(registry, probe.vehicles.get(id)!)!.fittingId;
      const doorwaysOf = (of: (typeof fittings)[number]) =>
        (of.wayIn ?? []).flat().map(({ owner, opening }) => ({ owner, opening }));
      const mine = doorwaysOf(fittings.find(({ id: fitting }) => fitting === wheel)!);
      return fittings.flatMap((seat) => {
        const theirs = doorwaysOf(seat).find(
          ({ owner, opening }) => !mine.some((door) => door.owner === owner && door.opening === opening),
        );
        return seat.id !== wheel && theirs ? [{ blueprint: each, other: { seat: seat.id, ...theirs } }] : [];
      });
    }) as [{ blueprint: string; other: { seat: string; owner: string; opening: string } }];
    const f = fixture(undefined, blueprint);
    expect(f.session.seat.sit(f.id)).toBe('seated');
    const wheel = f.session.seat.occupied!.fittingId;
    f.run();
    const own = ownDoorway(f.session);
    const before = openIds(f);
    for (const [why, doorway, outcome] of [
      ['another seat and its doorway named', { ...own, ...other }, 'noSeat'],
      ['the doorway of another seat', { ...own, owner: other.owner, opening: other.opening }, 'noDoor'],
      ['the doorway of a part that does not hold it', { ...own, owner: wheel }, 'noDoor'],
      ['another build', { ...own, vehicleId: own.vehicleId + 1 }, 'noSeat'],
    ] as const) {
      expect(f.session.seat.door(doorway), why).toBe(outcome);
      expect(f.session.seat.leave(doorway), why).toBe(outcome);
    }
    f.run(SECONDS_TO_SWING * 60);

    expect(openIds(f)).toEqual(before);
    expect(f.session.seat.occupied).toEqual({ vehicleId: f.id, fittingId: wheel });
    expect(f.session.seat.door(own), 'the same press, named rightly').toBe('operating');
  });
});

describe('a player on a climb', () => {
  it('is admitted into no seat until it ends', () => {
    const f = fixture(undefined, firstSeated, [-10, 1, 8.8]);
    for (const x of [-12, -11, -10, -9]) {
      for (const y of [1, 2, 3]) {
        f.world.setBlock(x, y, 6, SOLID);
        f.world.setBlock(x, y, 7, SOLID);
      }
    }
    const driver = f.session.seat.driverOf(f.id)!;
    f.run();
    f.holdJump();
    f.run();
    expect(f.session.ledge.climbing).toBe(true);
    expect(f.session.seat.admission(f.id, driver)).toMatchObject({ kind: 'refused', cause: 'climbing' });
  });
});
