import { clearBodyPoint } from '@skelly/engine/internal/core/bodyPointClearance.ts';
import {
  boxRelation,
  type ConvexPiece,
  convexPiece,
  levelAwayFrom,
  sweepBox,
  type TurnedBox,
} from '@skelly/engine/internal/core/convexQuery.ts';
import { type Body, CONTACT_SKIN, stepBody, stepBodyHorizontal } from '@skelly/engine/internal/core/physics.ts';
import { raycast } from '@skelly/engine/internal/core/raycast.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import { blockingHulls, projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { type VehicleSolids, vehicleRays } from '@skelly/engine/internal/core/vehicleSolids.ts';
import { Inventory } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { hullRegistry, parkHulls } from './vehicleHullSupport.ts';

// Bodies here are boxes in blocks of one metre, walking over a floor at height 0 and meeting fixed convex pieces.

const DT = 1 / 60;
const FLOOR = (_x: number, y: number): boolean => y < 0;

const boxOf = (min: Readonly<Vec3>, max: Readonly<Vec3>): TurnedBox => ({
  centre: min.map((low, axis) => (low + max[axis]!) / 2) as Vec3,
  half: min.map((low, axis) => (max[axis]! - low) / 2) as Vec3,
  yaw: 0,
});

/** The solids a body meets for some pieces, answered by the engine's own box queries. */
const solidsOver = (pieces: readonly ConvexPiece[], degrees = 45): VehicleSolids => ({
  walkableNormalY: Math.cos((degrees * Math.PI) / 180),
  maxGrade: Math.tan((degrees * Math.PI) / 180),
  sweep: (min, max, displacement) => {
    let first: ReturnType<VehicleSolids['sweep']>;
    for (const piece of pieces) {
      const outcome = sweepBox(boxOf(min, max), displacement, piece);
      if (outcome.kind === 'hit' && (first === undefined || outcome.fraction < first.fraction)) {
        first = {
          fraction: outcome.fraction,
          normal: outcome.normal,
          steep: piece.steep,
          away: levelAwayFrom(piece, boxOf(min, max).centre),
        };
      }
    }
    return first;
  },
  overlaps: (min, max) => pieces.some((piece) => boxRelation(boxOf(min, max), piece) === 'penetrating'),
  overlapping: (min, max) => pieces.filter((piece) => boxRelation(boxOf(min, max), piece) === 'penetrating'),
});

/** The corners of a box, turned about the vertical by `yaw`, as a convex piece. */
const block = (min: Vec3, max: Vec3, yaw = 0, steep?: true): ConvexPiece => {
  const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)];
  const vertices = Array.from({ length: 8 }, (_, bits): Vec3 => {
    const [x, y, z] = [bits & 1 ? max[0] : min[0], bits & 2 ? max[1] : min[1], bits & 4 ? max[2] : min[2]];
    return [cos * x + sin * z, y, -sin * x + cos * z];
  });
  return convexPiece({
    vertices,
    faces: [
      [0, 4, 6, 2],
      [1, 3, 7, 5],
      [0, 1, 5, 4],
      [2, 6, 7, 3],
      [0, 2, 3, 1],
      [4, 5, 7, 6],
    ],
    steep,
  });
};

/** A wedge rising from level at x = 0 to `rise` at x = `run`, `width` wide in z, with a vertical face at the top. */
const ramp = (run: number, rise: number, width: number): ConvexPiece =>
  convexPiece({
    vertices: [
      [0, 0, 0],
      [run, 0, 0],
      [run, rise, 0],
      [0, 0, width],
      [run, 0, width],
      [run, rise, width],
    ],
    faces: [
      [0, 1, 4, 3],
      [0, 2, 1],
      [3, 4, 5],
      [1, 2, 5, 4],
      [0, 3, 5, 2],
    ],
  });

const standing = (at: Vec3, onGround = false): Body => ({
  pos: [...at],
  vel: [0, 0, 0],
  halfWidth: 0.3,
  height: 1.8,
  onGround,
});

const walk = (
  body: Body,
  vehicles: VehicleSolids | undefined,
  {
    velocity: [vx, vz],
    ticks,
    each = () => undefined,
    terrain = FLOOR,
    stepHeight = 0.5,
  }: {
    velocity: readonly [number, number];
    ticks: number;
    each?: () => void;
    terrain?: (x: number, y: number, z: number) => boolean;
    stepHeight?: number;
  },
): void => {
  for (let tick = 0; tick < ticks; tick++) {
    body.vel[0] = vx;
    body.vel[2] = vz;
    stepBody(body, DT, terrain, { gravity: 9.81, stepHeight, vehicles });
    each();
  }
};

const boxOfBody = (body: Body): TurnedBox =>
  boxOf(
    [body.pos[0] - body.halfWidth, body.pos[1], body.pos[2] - body.halfWidth],
    [body.pos[0] + body.halfWidth, body.pos[1] + body.height, body.pos[2] + body.halfWidth],
  );

/** How far the body's nearest corner stands off the piece's face that points most along `facing`, square to that face. */
const standOff = (body: Body, piece: ConvexPiece, facing: Readonly<Vec3>): number => {
  const plane = piece.planes.reduce((best, next) =>
    next.normal[0] * facing[0] + next.normal[2] * facing[2] > best.normal[0] * facing[0] + best.normal[2] * facing[2]
      ? next
      : best,
  );
  const { centre, half } = boxOfBody(body);
  const corners = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sz): Vec3 => [centre[0] + sx * half[0], centre[1], centre[2] + sz * half[2]]),
  );
  return Math.min(...corners.map((corner) => plane.normal[0] * corner[0] + plane.normal[2] * corner[2] - plane.offset));
};

describe('a body walking into a vehicle piece', () => {
  it('keeps a skin of normal separation when it grazes a face at a shallow angle', () => {
    const wall = block([-10, 0, -0.5], [10, 2, 0.5], (5 * Math.PI) / 180);
    const body = standing([-2, 0, -1], true);
    walk(body, solidsOver([wall]), { velocity: [4, 0], ticks: 90 });
    expect(body.pos[0]).toBeGreaterThan(0);
    // Backing off a skin along the travel would leave a body sliding along a face about a tenth of a skin from it.
    expect(standOff(body, wall, [0, 0, -1])).toBeGreaterThan(0.99 * CONTACT_SKIN);
    expect(boxRelation(boxOfBody(body), wall)).not.toBe('penetrating');
  });

  it('slides along a slanted face with the unconsumed move on both axes, never into it', () => {
    const wall = block([-10, 0, -0.5], [10, 2, 0.5], Math.PI / 4);
    const body = standing([-3, 0, -3], true);
    const speed: [number, number] = [2.5, 0.5];
    walk(body, solidsOver([wall]), { velocity: speed, ticks: 240 });
    // The wall's face runs along (1, -1) / sqrt 2; a body that kept only its axis-aligned slide would have stopped.
    const along = (body.pos[0] - body.pos[2]) / Math.SQRT2;
    expect(along).toBeGreaterThan(0.8 * ((2.5 - 0.5) / Math.SQRT2) * 4);
    expect(boxRelation(boxOfBody(body), wall)).not.toBe('penetrating');
  });

  it('keeps sliding along a slanted face, at the speed along it, when terrain bends its move into that face', () => {
    // A terrain post the body is just leaving holds the x half of the first step, so the way actually taken runs into
    // the face sooner than the whole diagonal does, and has to be swept again.
    const post = (x: number, y: number, z: number): boolean => y < 0 || (x === 1 && z === -1 && y < 3);
    const along: [number, number] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    const out: [number, number] = [along[1], -along[0]];
    const start: Vec3 = [0.65, 0, 0.25];
    const velocity: [number, number] = [24, 24];
    const step = [velocity[0] * DT, velocity[1] * DT];
    /** How far the face stands off the body's nearest corner: less than the step closes. */
    const gap = 0.05;
    const nearest = [start[0] - 0.3, start[2] + 0.3];
    const at = (run: number, back: number, y: number): Vec3 => [
      nearest[0]! - out[0] * (gap + back) + along[0] * run,
      y,
      nearest[1]! - out[1] * (gap + back) + along[1] * run,
    ];
    const wall = convexPiece({
      vertices: [0, 2].flatMap((y) => [at(-1, 0, y), at(8, 0, y), at(8, 2, y), at(-1, 2, y)]),
      faces: [
        [0, 1, 2, 3],
        [4, 7, 6, 5],
        [0, 4, 5, 1],
        [1, 5, 6, 2],
        [2, 6, 7, 3],
        [3, 7, 4, 0],
      ],
    });
    const onFace = (x: number, z: number): number => x * along[0] + z * along[1];
    const unwalled = standing(start, true);
    walk(unwalled, solidsOver([]), { velocity, ticks: 1, terrain: post });
    expect(unwalled.pos[0] - start[0], 'the post holds the step’s x').toBeLessThan(step[0]!);

    const body = standing(start, true);
    walk(body, solidsOver([wall]), { velocity, ticks: 1, terrain: post });

    const into = velocity[0] * out[0] + velocity[1] * out[1];
    expect(into, 'the velocity leans into the face').toBeLessThan(0);
    expect(body.vel[0]).toBeCloseTo(velocity[0] - into * out[0], 5);
    expect(body.vel[2]).toBeCloseTo(velocity[1] - into * out[1], 5);
    const slid = onFace(body.pos[0] - start[0], body.pos[2] - start[2]);
    expect(slid).toBeGreaterThan(0.99 * onFace(step[0]!, step[1]!));
    expect(boxRelation(boxOfBody(body), wall)).not.toBe('penetrating');
  });

  it('keeps its speed beside a terrain wall that leaves its way clear of a piece the whole move would have met', () => {
    // The wall holds the x half of the move; the piece lies only where the x half would have carried the body.
    const wall = (x: number, y: number): boolean => y < 0 || (x === 1 && y < 3);
    const piece = block([1.05, 0, 0.5], [1.2, 2, 1]);
    const body = standing([0.65, 0, 0], true);
    walk(body, solidsOver([piece]), { velocity: [24, 24], ticks: 1, terrain: wall });
    expect(body.pos[2]).toBeCloseTo(24 * DT, 9);
    expect(body.vel[2]).toBeCloseTo(24, 9);
  });

  it('notes the ground it reaches at a face before it slides on to other ground', () => {
    // A face across the z move at z = x + 0.75, which the body meets past one cell line and slides over another.
    const along: Vec3 = [Math.SQRT1_2, 0, Math.SQRT1_2];
    const behind: Vec3 = [-Math.SQRT1_2, 0, Math.SQRT1_2];
    const at = (run: number, depth: number, y: number): Vec3 => [
      -0.75 + along[0] * run + behind[0] * depth,
      y,
      along[2] * run + behind[2] * depth,
    ];
    const face = convexPiece({
      vertices: [0, 2].flatMap((y) => [at(-1, 0, y), at(8, 0, y), at(8, 1, y), at(-1, 1, y)]),
      faces: [
        [0, 1, 2, 3],
        [4, 7, 6, 5],
        [0, 4, 5, 1],
        [1, 5, 6, 2],
        [2, 6, 7, 3],
        [3, 7, 4, 0],
      ],
    });
    const body = standing([0.95, 0, 0.9], true);
    const entered: Vec3[] = [];
    stepBodyHorizontal(body, {
      dx: 0,
      dz: 0.4,
      isSolid: FLOOR,
      params: {
        gravity: 9.81,
        stepHeight: 0.5,
        vehicles: solidsOver([face]),
        onGroundEntry: (cell) => entered.push(cell),
      },
    });
    expect(entered).toEqual([
      [0, 0, 1],
      [1, 0, 1],
    ]);
  });

  it('steps onto a low ledge with a walkable top and stands on it', () => {
    const ledge = block([0, 0, -1], [2, 0.3, 1]);
    const body = standing([-1, 0, 0], true);
    walk(body, solidsOver([ledge]), { velocity: [3, 0], ticks: 60 });
    expect(body.pos[0]).toBeGreaterThan(0);
    expect(body.pos[1]).toBeCloseTo(0.3, 3);
    expect(body.onGround).toBe(true);
  });

  it('does not climb a face steeper than the limit though it is no higher than a step', () => {
    const steep = ramp(0.2, 0.45, 2);
    const body = standing([-1, 0, 1], true);
    walk(body, solidsOver([steep]), { velocity: [3, 0], ticks: 60 });
    expect(body.pos[1]).toBeCloseTo(0, 3);
    expect(body.pos[0]).toBeLessThan(0);
  });

  it('climbs a face at exactly the limit', () => {
    const slope = ramp(0.4, 0.4, 2);
    const plateau = block([0.4, 0, 0], [3, 0.4, 2]);
    const body = standing([-1, 0, 1], true);
    walk(body, solidsOver([slope, plateau]), { velocity: [3, 0], ticks: 60 });
    expect(body.pos[1]).toBeCloseTo(0.4, 3);
    expect(body.onGround).toBe(true);
  });

  it('follows a walkable slope down without leaving the ground', () => {
    const slope = ramp(2, 1, 2);
    const body = standing([1.5, (1.5 + 0.3) / 2 + CONTACT_SKIN, 1], true);
    const airborne: boolean[] = [];
    walk(body, solidsOver([slope]), { velocity: [-2, 0], ticks: 40, each: () => airborne.push(!body.onGround) });
    expect(body.pos[0]).toBeLessThan(0.5);
    expect(airborne).not.toContain(true);
  });

  it('walks off a flat edge and falls', () => {
    const slab = block([0, 0, -1], [2, 0.3, 1]);
    const body = standing([1.5, 0.3, 0], true);
    const airborne: boolean[] = [];
    walk(body, solidsOver([slab]), { velocity: [2, 0], ticks: 60, each: () => airborne.push(!body.onGround) });
    expect(airborne).toContain(true);
    expect(body.pos[1]).toBeCloseTo(0, 3);
    expect(body.onGround).toBe(true);
  });

  it('is slid downhill by gravity when it lands on a face too steep to stand on', () => {
    const steep = ramp(1.5, 3, 3);
    const body = standing([0.5, 4, 1.5]);
    const standingOnTheSteepFace: boolean[] = [];
    walk(body, solidsOver([steep]), {
      velocity: [0, 0],
      ticks: 240,
      each: () => standingOnTheSteepFace.push(body.onGround && body.pos[1] > 0.01),
    });
    expect(standingOnTheSteepFace).not.toContain(true);
    expect(body.pos[0]).toBeLessThan(0.5 - 0.1);
  });

  it('is slid off a steep terrace whose baked top reads level, never left hanging on it', () => {
    const terrace = block([0, 0, 0], [3, 2, 3], 0, true);
    const body = standing([1.6, 4, 1.5]);
    const hanging: boolean[] = [];
    walk(body, solidsOver([terrace]), {
      velocity: [0, 0],
      ticks: 1200,
      each: () => hanging.push(body.onGround && body.pos[1] > 0.01),
    });
    expect(hanging).not.toContain(true);
    expect(body.pos[0]).toBeGreaterThan(3);
    expect(body.pos[1]).toBeCloseTo(0, 3);
  });

  describe('climbing a terrain ledge of one step', () => {
    // A ledge one block high, which a step of a block climbs; the awning is above the standing body but within the lifted one.
    const ledge = (x: number, y: number): boolean => y < 0 || (x >= 0 && y < 1);
    const awning = block([-1, 1.85, -1], [3, 1.9, 1]);
    const climb = (pieces: readonly ConvexPiece[]): Body => {
      const body = standing([-0.32, 0, 0], true);
      walk(body, solidsOver(pieces), { velocity: [3, 0], ticks: 1, terrain: ledge, stepHeight: 1 });
      return body;
    };

    it('climbs it where nothing hangs over it', () => {
      expect(climb([]).pos[1]).toBeCloseTo(1, 3);
    });

    it('is stopped by the ledge, not lifted into a piece hanging over it', () => {
      const body = climb([awning]);
      expect(body.pos[1]).toBeCloseTo(0, 3);
      expect(body.pos[0] + body.halfWidth).toBeLessThanOrEqual(0 + CONTACT_SKIN);
      // A refused step leaves the terrain's own stop, as a ledge too high does; a step made and undone after the fact would keep the speed.
      expect(body.vel[0]).toBe(0);
    });
  });

  describe('a move the terrain cuts short beside a post', () => {
    // The diagonal move passes below the post, but a wall in z leaves the x move, which does not.
    const post = block([0.5, 0, 0.4], [0.7, 2, 0.45]);
    const terrain = (_x: number, y: number, z: number): boolean => y < 0 || (z >= 1 && y < 3);
    const run = (pieces: readonly ConvexPiece[]): Body => {
      const body = standing([0, 0, 0.6], true);
      walk(body, solidsOver(pieces), { velocity: [27, 27], ticks: 1, terrain });
      return body;
    };

    it('never ends inside a piece that only the move terrain left to it runs into', () => {
      const body = run([post]);
      expect(boxRelation(boxOfBody(body), post)).not.toBe('penetrating');
      expect(body.pos[0]).toBeGreaterThan(0);
    });

    it('is held by that piece even while it escapes another it starts inside', () => {
      const base = block([-0.5, 0, 0.2], [0.2, 2, 0.8]);
      expect(boxRelation(boxOfBody(standing([0, 0, 0.6])), base)).toBe('penetrating');
      const body = run([base, post]);
      expect(boxRelation(boxOfBody(body), post)).not.toBe('penetrating');
      expect(body.pos[0]).toBeGreaterThan(0);
    });

    it('loses its way into the piece it is stopped by, as the first contact does', () => {
      expect(run([post]).vel[0]).toBeLessThanOrEqual(0);
    });
  });

  it('moves exactly as it does without vehicles where no piece comes near', () => {
    const far = block([40, 0, 40], [42, 3, 42]);
    const terrain = (x: number, y: number) => y < 0 || (x >= 2 && x < 3 && y < 0.4) || (x >= 5 && x < 6 && y < 2);
    const run = (vehicles: VehicleSolids | undefined): Body => {
      const body = standing([0, 0, 0], true);
      for (let tick = 0; tick < 240; tick++) {
        body.vel[0] = 3;
        body.vel[2] = 0.4;
        stepBody(body, DT, terrain, { gravity: 9.81, stepHeight: 0.5, vehicles });
      }
      return body;
    };
    expect(run(solidsOver([far]))).toEqual(run(undefined));
  });
});

describe('a ray at a parked vehicle', () => {
  const Block = 0.5;

  it('meets the pieces where they are and none of the cells they merely share', () => {
    const registry = hullRegistry();
    const inventory = new Inventory(registry);
    const id = parkHulls(inventory, 'hulls.rays', [3, 7, -2]);
    const occupancy = VehicleOccupancy.of(registry, inventory.vehicles, Block);
    const rays = vehicleRays(occupancy, Block);
    const hulls = projectBuild(registry, inventory.vehicles, Block, id).flatMap(blockingHulls);
    const low = [0, 1, 2].map((axis) => Math.min(...hulls.map(({ piece }) => piece.bounds.min[axis]!)));
    const high = [0, 1, 2].map((axis) => Math.max(...hulls.map(({ piece }) => piece.bounds.max[axis]!)));
    const reach = (high[0]! - low[0]! + 2) / Block;
    const cells = (cx: number, cy: number, cz: number) => occupancy.isSolid(cx, cy, cz);
    const shots: { exact: number | undefined; met: number | undefined; byCells: boolean }[] = [];
    for (let y = low[1]! - 0.1; y <= high[1]! + 0.1; y += 0.04) {
      for (let z = low[2]! - 0.1; z <= high[2]! + 0.1; z += 0.04) {
        const origin: Vec3 = [(low[0]! - 1) / Block, y / Block, z / Block];
        shots.push({
          exact: occupancy.castRayAtHulls([low[0]! - 1, y, z], [Block, 0, 0], reach)?.distance,
          met: raycast(origin, [1, 0, 0], reach, rays)?.distance,
          byCells: raycast(origin, [1, 0, 0], reach, cells) !== undefined,
        });
      }
    }
    for (const { exact, met } of shots) {
      expect(met === undefined).toBe(exact === undefined);
      if (exact !== undefined) {
        expect(met).toBeCloseTo(exact, 6);
      }
    }
    expect(shots.some(({ exact }) => exact !== undefined)).toBe(true);
    // The cells the pieces share would have stopped these rays, so the pieces are what lets them by.
    expect(shots.some(({ exact, byCells }) => exact === undefined && byCells)).toBe(true);
  });
});

describe('a point riding a body beside a vehicle piece', () => {
  it('is held off the piece itself, not off the cell edge the piece merely shares', () => {
    const plate = block([1.4, 0, -1], [1.5, 3, 1]);
    const body = { pos: [0, 0, 0] as Vec3, height: 1.8 };
    const reached = clearBodyPoint({
      body,
      point: [3, 1, 0],
      marginBlocks: 0.1,
      isSolid: () => false,
      vehicles: solidsOver([plate]),
    });
    expect(reached[0]).toBeGreaterThan(1);
    expect(reached[0]).toBeLessThan(1.4);
  });
});
