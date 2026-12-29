import {
  type ConvexSource,
  convexPiece,
  piecesOf,
  rayConvex,
  sweepBox,
  type TurnedBox,
} from '@skelly/engine/internal/core/convexQuery.ts';
import { modelBodyParts } from '@skelly/engine/internal/core/modelMass.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import { applyPose, IDENTITY_POSE, invertPose, type RigidPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import {
  blockingBoxes,
  blockingHulls,
  type HullId,
  type PlacedHull,
  projectBuild,
} from '@skelly/engine/internal/core/vehicleProjection.ts';
import { Inventory } from '@skelly/engine/inventory';
import { seatedPose, VehicleParts } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import type { MotionStage } from '@skelly/motion/motion';
import type { ModelBox } from '@skelly/thing-core/schema';
import { describe, expect, it, vi } from 'vitest';
import { kitModel, registry as kitRegistry, kitType, near, slot } from './stowedKitSupport.ts';
import { hullRegistry, parkHulls, wedgeAt } from './vehicleHullSupport.ts';

// Preparing a piece is what a query is meant to spare, so it is counted.
vi.mock(import('@skelly/engine/internal/core/convexQuery.ts'), { spy: true });

const BLOCK = 0.5;
type Facing = 'n' | 'e' | 's' | 'w';
const FACINGS: readonly Facing[] = ['n', 'e', 's', 'w'];

/** A point of a vehicle frame in the world of a build at `origin` facing `facing`, worked out by hand: a quarter turn each way. */
const worldOf = (origin: Readonly<Vec3>, facing: Facing, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [turnedX, turnedZ] = { n: [z, -x], e: [-x, -z], s: [-z, x], w: [x, z] }[facing] as [number, number];
  return [origin[0] * BLOCK + turnedX, origin[1] * BLOCK + y, origin[2] * BLOCK + turnedZ];
};

const fixture = (
  facing: Facing = 'e',
  origin: Vec3 = [3, 7, -2],
  swing?: readonly MotionStage[],
  registry = hullRegistry(1, swing),
) => {
  const inventory = new Inventory(registry);
  const id = parkHulls(inventory, `hulls.${facing}`, origin, facing);
  const build = () => inventory.vehicles.get(id)!;
  const parts = () => projectBuild(registry, inventory.vehicles, BLOCK, id);
  return { registry, inventory, vehicles: inventory.vehicles, id, build, parts, origin, facing };
};

const piecesOfModel = (registry: ReturnType<typeof hullRegistry>, model: string): ConvexSource[] =>
  Object.values(modelBodyParts(registry.models.get(model)!)).flatMap((part) => [...piecesOf(part)]);

/** Where the fixture's fitting `fittingId` and the kit in its slot stand at rest, vertex by vertex, in world metres. */
const restingVertices = ({ registry, build, origin, facing }: ReturnType<typeof fixture>, fittingId: string) => {
  const fitting = build().fittings.find(({ id }) => id === fittingId)!;
  const { at, mirror } = fitting;
  const vehicleFrame = (point: Readonly<Vec3>): Vec3 => [at[0] + point[0], at[1] + point[1], at[2] + point[2]];
  const own = piecesOfModel(registry, registry.items.get(fitting.item.type)!.model!).map(({ vertices }) =>
    vertices.map((vertex) =>
      worldOf(
        origin,
        facing,
        mirror ? [at[0] - vertex[0], at[1] + vertex[1], at[2] + vertex[2]] : vehicleFrame(vertex),
      ),
    ),
  );
  const seat = seatedPose(registry, {
    owner: fitting.item.type,
    slot: slot.id,
    item: kitType,
    mirror: mirror === true,
  });
  const kit = piecesOfModel(registry, kitModel).map(({ vertices }) =>
    vertices.map((vertex) =>
      worldOf(origin, facing, vehicleFrame(applyPose({ ...seat, translation: seat.translation }, vertex))),
    ),
  );
  return { own, kit };
};

type Pieces = readonly (readonly Readonly<Vec3>[])[];
const plain = (pieces: Pieces) => pieces.map((piece) => piece.map((vertex) => [...vertex]));
const nearly = (pieces: Pieces) =>
  pieces.map((piece) => piece.map((vertex) => vertex.map((value) => expect.closeTo(value, 9))));

describe('projecting convex pieces', () => {
  it.each(FACINGS)(
    'puts each part and its kit where the boxes are, reflected for a mirrored part, facing %s',
    (facing) => {
      const f = fixture(facing);
      const rack = f
        .parts()
        .filter(({ hulls, stowed }) => hulls.length > 0 || stowed.some((kit) => kit.hulls.length > 0));
      const mirrored = rack.map(
        ({ fittingId }) => f.build().fittings.find(({ id }) => id === fittingId)!.mirror === true,
      );
      // A pair that is not both a part and its reflection would not show a reflection.
      expect(mirrored).toContain(true);
      expect(mirrored).toContain(false);
      for (const part of rack) {
        const expected = restingVertices(f, part.fittingId);
        expect(plain(part.hulls.map(({ vertices }) => vertices))).toEqual(nearly(expected.own));
        expect(plain(part.stowed.flatMap(({ hulls }) => hulls.map(({ vertices }) => vertices)))).toEqual(
          nearly(expected.kit),
        );
      }
    },
  );

  it('projects parts whose models bake no pieces to none, as it did before pieces existed', () => {
    const unbaked = new Inventory(kitRegistry);
    const id = parkHulls(unbaked, 'hulls.unbaked', [3, 7, -2]);
    const parts = projectBuild(kitRegistry, unbaked.vehicles, BLOCK, id);
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.flatMap(blockingHulls)).toEqual([]);
  });

  it.each([
    { open: false, carried: false },
    { open: true, carried: false },
    { open: false, carried: true },
    { open: true, carried: true },
  ])('poses pieces as the part stands: open $open, carried $carried', ({ open, carried }) => {
    const f = fixture('n');
    const shut = restingVertices(f, near.id);
    if (open) {
      f.vehicles.setOpen(f.registry, f.id, near.id, true);
    }
    if (carried) {
      f.vehicles.carry(f.id, { pose: { ...IDENTITY_POSE, translation: [0, 0, 40] }, moving: false });
    }
    const part = f.parts().find(({ fittingId }) => fittingId === near.id)!;
    // The pose is where the part stands moved from where it is built, so the shut pieces carried by it are the open ones.
    const move = (vertices: readonly Vec3[]) => vertices.map((vertex) => applyPose(part.pose, vertex));
    expect(plain(part.hulls.map(({ vertices }) => vertices))).toEqual(nearly(shut.own.map(move)));
    expect(plain(part.stowed.flatMap(({ hulls }) => hulls.map(({ vertices }) => vertices)))).toEqual(
      nearly(shut.kit.map(move)),
    );
    if (open) {
      const moved = part.hulls[0]!.vertices[0]!.map((value, axis) => value - shut.own[0]![0]![axis]!);
      expect(Math.hypot(...moved), 'an open door moves its pieces').toBeGreaterThan(0.1);
    }
  });
});

/** Every standing build's pieces, enumerated by projecting each build, in the order the index answers. */
const everyHull = (f: ReturnType<typeof fixture>): PlacedHull[] =>
  [...f.vehicles.records]
    .filter(([id]) => f.vehicles.stands(id))
    .flatMap(([id]) => projectBuild(f.registry, f.vehicles, BLOCK, id).flatMap(blockingHulls));

const centre = ({ piece }: PlacedHull): Vec3 =>
  [0, 1, 2].map(
    (axis) => piece.vertices.reduce((sum, vertex) => sum + vertex[axis]!, 0) / piece.vertices.length,
  ) as Vec3;

/** What the occupancy's queries must answer, from every piece of every standing build with no index. */
const exhaustive = (hulls: readonly PlacedHull[]) => ({
  sweep: (box: TurnedBox, move: Vec3) => {
    let hit: { id: HullId; fraction: number } | undefined;
    const penetrating: HullId[] = [];
    for (const { id, piece } of hulls) {
      const outcome = sweepBox(box, move, piece);
      if (outcome.kind === 'penetrating') {
        penetrating.push(id);
      } else if (outcome.kind === 'hit' && (hit === undefined || outcome.fraction < hit.fraction)) {
        hit = { id, fraction: outcome.fraction };
      }
    }
    return { hit: hit && { id: hit.id, fraction: hit.fraction }, penetrating };
  },
  ray: (origin: Readonly<Vec3>, direction: Readonly<Vec3>, reach: number) => {
    let nearest: { id: HullId; distance: number } | undefined;
    for (const { id, piece } of hulls) {
      const hit = rayConvex(origin, direction, piece, reach);
      if (hit && (nearest === undefined || hit.distance < nearest.distance)) {
        nearest = { id, distance: hit.distance };
      }
    }
    return nearest;
  },
});

/** A few builds side by side that turn each way, and one far off that no query comes near. */
const crowd = (registry = hullRegistry()) => {
  const f = fixture('e', undefined, undefined, registry);
  for (const [at, facing] of FACINGS.entries()) {
    parkHulls(f.inventory, `crowd.${facing}`, [12 * (at + 1), 7, -2], facing);
  }
  parkHulls(f.inventory, 'crowd.far', [4000, 7, 4000], 'w');
  return f;
};

const AXES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/** Boxes a step off the middle of each piece, upright and turned, each sent through it and away, and the ray from each. */
const probes = (hulls: readonly PlacedHull[]) =>
  hulls.flatMap((hull) => {
    const target = centre(hull);
    const inside = { box: { centre: target, half: [0.02, 0.02, 0.02], yaw: 0 } as TurnedBox, move: [0, 0, 0] as Vec3 };
    return [
      { ...inside, direction: [1, 0, 0] as Vec3 },
      ...[0, Math.PI / 6].flatMap((yaw) =>
        AXES.flatMap(([dx, dz]) =>
          [-2, 2].map((reach) => ({
            box: { centre: [target[0] + dx, target[1], target[2] + dz], half: [0.1, 0.1, 0.1], yaw } as TurnedBox,
            move: [reach * dx, 0, reach * dz] as Vec3,
            direction: [-dx, 0, -dz] as Vec3,
          })),
        ),
      ),
    ];
  });

describe('querying the pieces of standing builds', () => {
  it('answers sweeps, overlaps and rays as the exhaustive enumeration of every piece does', () => {
    const f = crowd();
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    const hulls = everyHull(f);
    const reference = exhaustive(hulls);
    const asked = probes(hulls);
    const answers = asked.map(({ box, move }) => occupancy.sweepHulls(box, move));
    answers.forEach((swept, at) => {
      const { box, move, direction } = asked[at]!;
      const expected = reference.sweep(box, move);
      expect(swept.penetrating).toEqual(expected.penetrating);
      expect(swept.hit && { id: swept.hit.id, fraction: swept.hit.fraction }).toEqual(expected.hit);
      expect(occupancy.overlappingHulls(box)).toEqual(reference.sweep(box, [0, 0, 0]).penetrating);
      const ray = occupancy.castRayAtHulls(box.centre, direction, 3);
      expect(ray && { id: ray.id, distance: ray.distance }).toEqual(reference.ray(box.centre, direction, 3));
    });
    // Queries that never hit, or never miss, would let the index drop every candidate and still agree.
    expect(answers.some(({ hit }) => hit)).toBe(true);
    expect(answers.some(({ hit }) => !hit)).toBe(true);
    expect(answers.some(({ penetrating }) => penetrating.length > 0)).toBe(true);
  });

  it('files each build once however many columns its pieces reach across', () => {
    const f = crowd();
    const parts = VehicleParts.of(f.registry, f.vehicles, BLOCK);
    const wide = parts.hullsNear([-1e5, -1e5, -1e5], [1e5, 1e5, 1e5]);
    expect(wide.map(({ id }) => JSON.stringify(id))).toEqual(everyHull(f).map(({ id }) => JSON.stringify(id)));
    expect(new Set(wide.map(({ id }) => JSON.stringify(id))).size).toBe(wide.length);
  });

  it('prepares only the pieces a query comes near, and answers in the same order whichever were prepared first', () => {
    /** How many pieces stand together at each end: more than are prepared in one go. */
    const group = 48;
    // The racks' one array of pieces: `group` at a box, then `group` far above it.
    const twoEnded = () => {
      const registry = hullRegistry();
      const [first, ...rest] = Object.values(modelBodyParts(registry.models.get('fixture_rack_model')!)).filter(
        (part) => (part.collision ?? []).length > 0,
      );
      const { min } = first!.collision![0] as ModelBox;
      const wedges = (at: Readonly<Vec3>) => Array.from({ length: group }, () => wedgeAt(at, 0.2));
      Object.assign(first!, { collisionPieces: [...wedges(min), ...wedges([min[0], min[1] + 10, min[2]])] });
      for (const part of rest) {
        Object.assign(part, { collisionPieces: [] });
      }
      return registry;
    };
    const stood = () => {
      const f = crowd(twoEnded());
      // Over the first build, in its columns and far above it.
      parkHulls(f.inventory, 'hulls.above', [3, 207, -2]);
      return f;
    };
    // Where the pieces stand, asked of another copy so that nothing here is prepared by asking.
    const twin = everyHull(stood());
    const f = stood();
    const nearOwn = ({ id }: PlacedHull) => id.vehicleId === f.id && id.fittingId === near.id && id.slot === undefined;
    const parts = VehicleParts.of(f.registry, f.vehicles, BLOCK);
    // At the end that comes later in the array, so that it is prepared before the earlier one.
    const later = centre(twin.find((hull) => nearOwn(hull) && hull.id.piece === group)!);
    vi.mocked(convexPiece).mockClear();
    const local = parts.hullsNear(later, later);
    const preparedNear = vi.mocked(convexPiece).mock.results.map(({ value }) => value);

    for (const [vehicleId] of [...f.vehicles.records].reverse()) {
      const there = centre(twin.find(({ id }) => id.vehicleId === vehicleId)!);
      expect(parts.hullsNear(there, there).length).toBeGreaterThan(0);
    }
    const wide = parts.hullsNear([-1e5, -1e5, -1e5], [1e5, 1e5, 1e5]);
    const preparedAll = vi.mocked(convexPiece).mock.calls.length;

    expect(local.length).toBeGreaterThan(0);
    expect(preparedAll, 'each piece is prepared once').toBe(wide.length);
    const ofFirst = wide.filter(({ id }) => id.vehicleId === f.id).map(({ piece }) => piece);
    expect(
      preparedNear.every((piece) => ofFirst.includes(piece)),
      'none of another build',
    ).toBe(true);
    const otherEnd = wide.filter((hull) => nearOwn(hull) && hull.id.piece < group);
    expect(otherEnd).toHaveLength(group);
    // One go may hold pieces of both ends, so only some of the far one must stay unprepared.
    expect(
      otherEnd.some(({ piece }) => !preparedNear.includes(piece)),
      'not all of the far end of the same array',
    ).toBe(true);
    expect(wide.map(({ id }) => id)).toEqual(everyHull(f).map(({ id }) => id));
  });

  it('prepares no piece of a build a slanted ray passes by inside the box around it', () => {
    const stood = () => {
      const f = fixture('e');
      parkHulls(f.inventory, 'hulls.beyond', [43, 7, 58]);
      return f;
    };
    // Where the pieces stand, asked of another copy so that nothing here is prepared by asking.
    const twin = everyHull(stood());
    const f = stood();
    const target = twin.find(({ id }) => id.vehicleId !== f.id)!;
    const aim = centre(target);
    // Level and diagonal, from far enough back that the box around the ray holds the first build too.
    const origin: Vec3 = [aim[0] - 34, aim[1], aim[2] - 34];
    const direction: Vec3 = [Math.SQRT1_2, 0, Math.SQRT1_2];
    const reach = 60;
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    vi.mocked(convexPiece).mockClear();
    const hit = occupancy.castRayAtHulls(origin, direction, reach);
    const prepared = vi.mocked(convexPiece).mock.results.map(({ value }) => value);

    expect({ id: hit?.id, distance: hit?.distance }).toEqual(exhaustive(twin).ray(origin, direction, reach));
    expect(hit?.id.vehicleId).not.toBe(f.id);
    const end = origin.map((value, axis) => value + direction[axis]! * reach) as Vec3;
    const inBox = VehicleParts.of(f.registry, f.vehicles, BLOCK)
      .hullsNear(origin, end)
      .filter(({ id }) => id.vehicleId === f.id);
    expect(inBox.length, 'the box around the ray holds the build passed by').toBeGreaterThan(0);
    expect(inBox.filter(({ piece }) => prepared.includes(piece))).toEqual([]);
  });

  it('loses no hit by pruning along the ray: on an axis, along a face or an edge, from inside, and just short', () => {
    const f = crowd();
    const hulls = everyHull(f);
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    const truth = exhaustive(hulls);
    const rays = hulls.flatMap((hull) => {
      const { min, max } = hull.piece.bounds;
      const middle = centre(hull);
      return [0, 1, 2].flatMap((axis) => {
        const others = [0, 1, 2].filter((other) => other !== axis) as [number, number];
        // Through the middle, along one face of the box around the piece, and along one edge of it.
        const lines = [
          middle,
          middle.with(others[0], min[others[0]]!),
          middle.with(others[0], min[others[0]]!).with(others[1], max[others[1]]!),
        ] as Vec3[];
        return lines.flatMap((line) =>
          [1, -1].flatMap((sign) => {
            const direction = [0, 0, 0].with(axis, sign) as Vec3;
            const origin = line.with(axis, line[axis]! - 3 * sign) as Vec3;
            const slanted = direction.with(others[0], 0.1) as Vec3;
            return [
              { origin, direction, reach: 8 },
              { origin, direction: slanted, reach: 8 },
              { origin: line, direction, reach: 8 },
            ];
          }),
        );
      });
    });
    const met = rays.map(({ origin, direction, reach }) => truth.ray(origin, direction, reach));
    const short = rays.flatMap((ray, index) => {
      const distance = met[index]?.distance;
      return distance ? [-1e-7, 1e-7].map((past) => ({ ...ray, reach: distance + past })) : [];
    });
    const all = [...rays, ...short];
    const expected = [...met, ...short.map(({ origin, direction, reach }) => truth.ray(origin, direction, reach))];

    expect(short.length).toBeGreaterThan(0);
    expect(
      met.some((hit) => hit?.distance === 0),
      'some start inside a piece',
    ).toBe(true);
    expect(
      all.map(({ origin, direction, reach }) => {
        const hit = occupancy.castRayAtHulls(origin, direction, reach);
        return hit && { id: hit.id, distance: hit.distance };
      }),
    ).toEqual(expected);
  });

  it('keeps the first piece of equal contacts, so a tie never depends on the order the index was walked', () => {
    const registry = hullRegistry(2);
    const inventory = new Inventory(registry);
    const id = parkHulls(inventory, 'hulls.ties', [3, 7, -2]);
    const occupancy = VehicleOccupancy.of(registry, inventory.vehicles, BLOCK);
    const doubled = projectBuild(registry, inventory.vehicles, BLOCK, id)
      .filter(({ hulls }) => hulls.length === 2)
      .flatMap((part) => blockingHulls(part).filter(({ id: hull }) => hull.slot === undefined));
    const target = doubled[0]!;
    const aim = centre(target);
    const swept = occupancy.sweepHulls(
      { centre: [aim[0] - 1, aim[1], aim[2]], half: [0.05, 0.05, 0.05], yaw: 0 },
      [2, 0, 0],
    );
    expect(swept.hit?.id).toMatchObject({ fittingId: target.id.fittingId, slot: undefined, piece: 0 });
    // Without the twin the same piece is hit at the same fraction, so the tie was real.
    expect(doubled.filter(({ id: hull }) => hull.fittingId === target.id.fittingId)).toHaveLength(2);
  });

  it('refuses an unbounded ray, whose zero components would make the index box NaN', () => {
    const f = fixture();
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    expect(() => occupancy.castRayAtHulls([0, 0, 0], [1, 0, 0], Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('refuses a channel, which pieces are not part of', () => {
    const f = fixture();
    const sight = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK, 'sight');
    expect(() => sight.overlappingHulls({ centre: [0, 0, 0], half: [1, 1, 1], yaw: 0 })).toThrow('physical');
  });
});

describe('keeping the pieces as the builds change', () => {
  /** A box on the hull's centre, which a sweep of nothing finds overlapping that piece and no other. */
  const onTop = (hull: PlacedHull): TurnedBox => ({ centre: centre(hull), half: [0.02, 0.02, 0.02], yaw: 0 });

  it('sees a door that opens within the cells it already filled, after the build was queried', () => {
    const f = fixture('n', [3, 7, -2], [{ kind: 'slide', direction: [0, 1, 0], travel: 0.1, share: 1 }]);
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    const doorHull = (): PlacedHull =>
      everyHull(f).find(({ id }) => id.fittingId === near.id && id.slot === undefined)!;
    const shut = doorHull();
    const cells = () =>
      occupancy
        .cellsOf(f.id)
        .map((cell) => cell.join(','))
        .sort();
    const cellsShut = cells();
    // Warm the build's projection and its index before the door moves.
    expect(occupancy.overlappingHulls(onTop(shut))).toEqual([shut.id]);

    f.vehicles.setOpen(f.registry, f.id, near.id, true);
    expect(cells(), 'the door opens within the cells it filled').toEqual(cellsShut);
    const open = doorHull();
    expect(centre(open), 'the open door has moved').not.toEqual(centre(shut));
    expect(occupancy.overlappingHulls(onTop(open))).toEqual([open.id]);
    expect(occupancy.overlappingHulls(onTop(shut)), 'nothing is left where the door stood').toEqual([]);
    expect(occupancy.sweepHulls(onTop(shut), [0, 0, 0]).penetrating).toEqual([]);

    f.vehicles.setOpen(f.registry, f.id, near.id, false);
    expect(occupancy.overlappingHulls(onTop(shut))).toEqual([shut.id]);
  });

  it('finds pieces that stick out past the collision boxes, wherever opening or turning the build takes them', () => {
    const registry = hullRegistry();
    /** Gives each of the model's parts one more piece, far above its first box as `placed` stands it. */
    const stickOut = (modelId: string, placed: RigidPose) => {
      for (const part of Object.values(modelBodyParts(registry.models.get(modelId)!))) {
        const [box] = (part.collision ?? []) as readonly ModelBox[];
        if (box) {
          const [x, y, z] = applyPose(placed, box.min);
          const above = applyPose(invertPose(placed), [x, y + 10, z]);
          Object.assign(part, { collisionPieces: [...piecesOf(part), wedgeAt(above, 0.2)] });
        }
      }
    };
    stickOut('fixture_rack_model', IDENTITY_POSE);
    // The kit is seated turned, so up for it is not its model's up.
    stickOut(kitModel, seatedPose(registry, { owner: 'fixture_rack', slot: slot.id, item: kitType, mirror: false }));
    const f = fixture('n', [3, 7, -2], undefined, registry);
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    /** The near door's pieces and its kit's that no collision box of the build reaches up to. */
    const sticking = (): PlacedHull[] => {
      const parts = f.parts();
      const top = Math.max(...parts.flatMap(blockingBoxes).map(({ max }) => max[1]));
      return parts
        .filter(({ fittingId }) => fittingId === near.id)
        .flatMap(blockingHulls)
        .filter(({ piece }) => piece.bounds.min[1] > top);
    };
    const found = (hulls: readonly PlacedHull[]) => {
      for (const hull of hulls) {
        expect(occupancy.overlappingHulls(onTop(hull))).toContainEqual(hull.id);
      }
    };
    const clear = (hulls: readonly PlacedHull[]) => {
      for (const hull of hulls) {
        expect(occupancy.overlappingHulls(onTop(hull))).toEqual([]);
      }
    };

    const shut = sticking();
    expect(shut.map(({ id }) => id.slot)).toContain(undefined);
    expect(shut.map(({ id }) => id.slot)).toContain(slot.id);
    found(shut);

    f.vehicles.setOpen(f.registry, f.id, near.id, true);
    const open = sticking();
    expect(open).toHaveLength(shut.length);
    const left = shut.filter((hull, at) => Math.hypot(...centre(hull).map((v, i) => v - centre(open[at]!)[i]!)) > 0.1);
    expect(left.length, 'opening moves some of them').toBeGreaterThan(0);
    found(open);
    clear(left);

    const [cos, sin] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    f.vehicles.carry(f.id, {
      pose: { rotation: [cos, 0, sin, 0, 1, 0, -sin, 0, cos], translation: [0, 0, 40] },
      moving: false,
    });
    f.vehicles.settle(() => true);
    const turned = sticking();
    expect(turned).toHaveLength(shut.length);
    found(turned);
    clear(open);
  });

  it('drops a build that ends and brings it back when a saved state returns', () => {
    const f = fixture();
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    const hull = everyHull(f)[0]!;
    const saved = f.vehicles.snapshotState();
    expect(occupancy.overlappingHulls(onTop(hull))).toContainEqual(hull.id);

    f.vehicles.end(f.id);
    expect(occupancy.overlappingHulls(onTop(hull))).toEqual([]);
    expect(VehicleParts.of(f.registry, f.vehicles, BLOCK).hullsNear([-1e5, -1e5, -1e5], [1e5, 1e5, 1e5])).toEqual([]);

    f.vehicles.restoreState(f.registry, saved);
    expect(occupancy.overlappingHulls(onTop(hull))).toContainEqual(hull.id);
  });

  it('answers for the saved state after a restore that undoes a door, not for the one it was warmed on', () => {
    const f = fixture('n');
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    const door = () => everyHull(f).find(({ id }) => id.fittingId === near.id && id.slot === undefined)!;
    const shut = door();
    const saved = f.vehicles.snapshotState();
    f.vehicles.setOpen(f.registry, f.id, near.id, true);
    const open = door();
    expect(occupancy.overlappingHulls(onTop(open))).toEqual([open.id]);

    f.vehicles.restoreState(f.registry, saved);
    expect(occupancy.overlappingHulls(onTop(open))).toEqual([]);
    expect(occupancy.overlappingHulls(onTop(shut))).toEqual([shut.id]);
  });

  it('is blocked only by builds that stand, and by a carried one where it stands', () => {
    const f = fixture('n');
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    const hull = everyHull(f)[0]!;
    const here = onTop(hull);
    const move: Vec3 = [0, 0, 40];
    const there = { ...here, centre: here.centre.map((value, axis) => value + move[axis]!) as Vec3 };
    // Asked while it stands, so what follows must drop what was answered then.
    expect(occupancy.overlappingHulls(here)).toContainEqual(hull.id);
    f.vehicles.carry(f.id, { pose: { ...IDENTITY_POSE, translation: move }, moving: true });
    // Found where it now is, which projects it, and still not in anybody's way.
    expect(VehicleParts.of(f.registry, f.vehicles, BLOCK).near(there.centre, there.centre)).toContain(f.id);
    expect(occupancy.overlappingHulls(there), 'a moving build blocks nothing where it is carried').toEqual([]);
    expect(occupancy.overlappingHulls(here)).toEqual([]);

    f.vehicles.carry(f.id, { pose: { ...IDENTITY_POSE, translation: move }, moving: false });
    expect(occupancy.overlappingHulls(there), 'a stopped build waits to stand').toEqual([]);

    f.vehicles.settle(() => true);
    expect(occupancy.overlappingHulls(there)).toContainEqual(hull.id);
    expect(occupancy.overlappingHulls(here)).toEqual([]);

    f.vehicles.carry(f.id, { pose: { ...IDENTITY_POSE, translation: move }, moving: true });
    expect(occupancy.overlappingHulls(there), 'pieces go as soon as it starts to move').toEqual([]);
  });

  it('never saves what it derives', () => {
    const f = fixture();
    const before = JSON.stringify(f.vehicles.snapshotState());
    const occupancy = VehicleOccupancy.of(f.registry, f.vehicles, BLOCK);
    occupancy.sweepHulls({ centre: [0, 0, 0], half: [1, 1, 1], yaw: 0 }, [1, 0, 0]);
    expect(JSON.stringify(f.vehicles.snapshotState())).toBe(before);
  });
});
