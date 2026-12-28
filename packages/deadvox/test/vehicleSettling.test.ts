/**
 * What `planSettling` refuses of a world laid out by hand, for the ground and obstructions a played car rarely meets
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import { actionText } from '@skelly/engine/input';
import type { ConvexPiece } from '@skelly/engine/internal/core/convexQuery.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { Body } from '@skelly/engine/internal/core/physics.ts';
import { KeptGeometry } from '@skelly/engine/internal/core/vehicleKept.ts';
import { groundOf } from '@skelly/engine/internal/core/vehicleLie.ts';
import { applyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { buildFramePose, livePartBoxes } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { planSettling, type SettleSurroundings } from '@skelly/engine/internal/core/vehicleSettling.ts';
import { Inventory } from '@skelly/engine/inventory';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { ORIGIN, registry, scale } from './vehicleDriveReplaySupport.ts';

const s = scale.blockSize;
const { inTheWay } = actionText(registry).vehicleParts;
const unheld = coreMessage(registry, 'carGroundWontHold');
/** The row of cells standing on the floor, which ends at the car's origin. */
const [, ROW] = ORIGIN;

/** A hatchback without the wheels `absent` names, standing on its origin. */
const car = (absent: readonly string[]) => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = inventory.registerVehicle(
    { blueprint: 'hatchback', placementKey: 'settling', origin: ORIGIN, facing: 'n' },
    absent,
  );
  // Somebody with no body here, beside the car, for what a job lays down.
  inventory.dropFeet = () => [ORIGIN[0] - 6, ROW, ORIGIN[2]];
  return { inventory, id };
};
type Car = ReturnType<typeof car>;

const fittingsWith = ({ inventory, id }: Car, fittingId: string) => {
  const vehicle = inventory.vehicles.get(id)!;
  const site = vehicle.sites.find((entry) => entry.id === fittingId)!;
  const spare = inventory.create(vehicle.fittings.find((fitting) => fitting.id === 'front_wheel_near')!.item.type);
  return [...vehicle.fittings, { id: fittingId, ...copyVehicleWorkPlacement(site), item: spare }];
};
const fittingsWithout = ({ inventory, id }: Car, fittingId: string) =>
  inventory.vehicles.get(id)!.fittings.filter((fitting) => fitting.id !== fittingId);

/** The cell of the floor row the wheel place `fittingId` is over. */
const placeOf = (stage: Car, fittingId: string): Vec3 => {
  const { inventory, id } = stage;
  const site = inventory.vehicles.get(id)!.sites.find((entry) => entry.id === fittingId)!;
  const [x, , z] = applyPose(buildFramePose(inventory.vehicles, s, id), site.at);
  return [Math.floor(x / s), ROW, Math.floor(z / s)];
};

interface World {
  /** Cells of terrain over the floor. */
  readonly blocks?: readonly Vec3[];
  readonly furniture?: readonly Vec3[];
  /** Columns, by their cell, with no ground in them. */
  readonly holes?: readonly Vec3[];
  readonly over?: Partial<SettleSurroundings>;
}

/** Flat ground with what a case lays on it. */
const around = ({ blocks = [], furniture = [], holes = [], over = {} }: World = {}): SettleSurroundings => {
  const has = (cells: readonly Vec3[], x: number, y: number, z: number) =>
    cells.some(([a, b, c]) => a === x && b === y && c === z);
  const inHole = (x: number, z: number) => holes.some(([a, , c]) => Math.abs(a - x) <= 1 && Math.abs(c - z) <= 1);
  const terrain = (x: number, y: number, z: number) => (y < ROW && !inHole(x, z)) || has(blocks, x, y, z);
  const slopes = over.slopes ?? (() => undefined);
  return {
    solid: (x, y, z) => terrain(x, y, z) || has(furniture, x, y, z),
    floorY: 0,
    terrain,
    ground: groundOf(terrain, slopes, s),
    slopes,
    loaded: () => true,
    otherBuildOverlaps: () => false,
    player: () => undefined,
    others: () => [],
    seatedIn: () => undefined,
    ...over,
  };
};

const putting = (stage: Car, fittingId: string, world: World = {}) =>
  planSettling(stage.inventory, around(world), {
    vehicleId: stage.id,
    after: fittingsWith(stage, fittingId),
    blockSize: s,
  });
const taking = (stage: Car, fittingId: string, world: World = {}) =>
  planSettling(stage.inventory, around(world), {
    vehicleId: stage.id,
    after: fittingsWithout(stage, fittingId),
    blockSize: s,
  });

const bodyAt = ([x, y, z]: Vec3): Body => ({
  pos: [x + 0.5, y, z + 0.5],
  vel: [0, 0, 0],
  halfWidth: 0.3 / s,
  height: 1.7 / s,
  onGround: true,
});
const around_ = (cell: Vec3) => (piece: ConvexPiece) =>
  cell.every((value, axis) => piece.bounds.min[axis]! < (value + 1) * s && piece.bounds.max[axis]! > value * s);

const PLACE = 'rear_wheel_near';
const HOLE = 'rear_wheel_far';
const ON_ONE = ['front_wheel_near', 'front_wheel_far', 'rear_wheel_far'];

/** What may stand where a wheel goes on, as the world it makes and what the job says. */
const IN_ITS_PLACE: readonly [string, (place: Vec3) => World, string][] = [
  ['furniture', (place) => ({ furniture: [place] }), inTheWay.other],
  ['somebody', (place) => ({ over: { player: () => bodyAt(place) } }), inTheWay.player],
  ['another car', (place) => ({ over: { otherBuildOverlaps: around_(place) } }), inTheWay.other],
];

describe('a wheel going on a car that stays where it is', () => {
  it.each(IN_ITS_PLACE)('is not closed around %s', (_name, world, reason) => {
    const stage = car([PLACE]);
    expect(putting(stage, PLACE).refusal).toBeUndefined();
    expect(putting(stage, PLACE, world(placeOf(stage, PLACE))).refusal).toBe(reason);
  });

  const hanging = (stage: Car, world: World = {}) => putting(stage, PLACE, { holes: [placeOf(stage, HOLE)], ...world });

  it('goes on into the earth where a hub hangs over a hole', () => {
    const stage = car([PLACE]);
    expect(hanging(stage, { blocks: [placeOf(stage, PLACE)] })).toEqual({});
  });

  it.each(IN_ITS_PLACE)('over a hole is still not closed around %s', (_name, world, reason) => {
    const stage = car([PLACE]);
    expect(hanging(stage, world(placeOf(stage, PLACE))).refusal).toBe(reason);
  });

  it('is not put where its tyre would reach over a column that is not there to read', () => {
    const stage = car([PLACE]);
    const { inventory, id } = stage;
    const after = fittingsWith(stage, PLACE);
    const wheel = after.at(-1)!;
    const frame = buildFramePose(inventory.vehicles, s, id);
    const boxes = livePartBoxes(
      registry,
      { ...inventory.vehicles.get(id)!, fittings: [{ ...wheel, supportedBy: [] }] },
      new Map(),
    );
    const reach = Math.max(
      ...boxes.get(PLACE)!.pieces.flatMap(({ vertices }) => vertices.map((vertex) => applyPose(frame, vertex)[2])),
    );
    // A real car's body covers every column its wheels do, so this one goes on set out, its tyre alone over the next.
    const column = Math.ceil(reach / s);
    const along = Math.floor(applyPose(frame, wheel.at)[0] / s);
    const out = column * s - reach + 0.08;
    const { rotation: r } = frame;
    const set = {
      ...wheel,
      at: [wheel.at[0] + r[6] * out, wheel.at[1] + r[7] * out, wheel.at[2] + r[8] * out] as Vec3,
    };
    const put = (world: World = {}) =>
      planSettling(inventory, around(world), { vehicleId: id, after: [...after.slice(0, -1), set], blockSize: s });
    expect(put().refusal).toBeUndefined();
    expect(put({ over: { loaded: (x, z) => !(x === along && z === column) } }).refusal).toBe(unheld);
  });

  /** Kept shapes that are all dropped before the `cut`th thing asked for, as a full store drops them. */
  class Dropping extends KeptGeometry {
    asked = 0;
    readonly cut: number;
    constructor(cut: number) {
      super();
      this.cut = cut;
    }
    override get<T>(...[vehicles, vehicleId, key, make]: Parameters<KeptGeometry['get']>): T {
      if (this.asked === this.cut) {
        super.get(vehicles, -1, key, () => undefined);
      }
      this.asked += 1;
      return super.get(vehicles, vehicleId, key, make) as T;
    }
  }

  it('is judged the same as afresh whenever its kept shapes were dropped part of the way', () => {
    const stage = car([PLACE]);
    const { inventory, id } = stage;
    const frame = buildFramePose(inventory.vehicles, s, id);
    const [roof] = [...livePartBoxes(registry, inventory.vehicles.get(id)!, new Map()).values()]
      .flatMap(({ pieces }) => pieces)
      .map(({ vertices }) => vertices.map((vertex) => applyPose(frame, vertex)))
      .toSorted((a, b) => Math.max(...b.map(([, y]) => y)) - Math.max(...a.map(([, y]) => y)));
    const mean = (axis: 0 | 2) => roof!.reduce((sum, vertex) => sum + vertex[axis], 0) / roof!.length;
    const onRoof: Body = {
      ...bodyAt([0, 0, 0]),
      pos: [mean(0) / s, Math.max(...roof!.map(([, y]) => y)) / s, mean(2) / s],
    };
    // A thing lying on or under the far end of the car, which only a car that moves has to be cleared of.
    const { keepClear } = putting(stage, PLACE);
    const [farX, , farZ] = placeOf(stage, 'front_wheel_far');
    const thing = inventory.create(fittingsWith(stage, PLACE).at(-1)!.item.type);
    const near = [-2, -1, 0, 1, 2];
    const lain = near.some((dx) =>
      near.some((dz) =>
        [0, 1, 2, 3, 4].some((up) => {
          const pos: Vec3 = [farX + dx, ROW + up, farZ + dz];
          return keepClear!(...pos) && inventory.add(thing, { kind: 'pile', pos });
        }),
      ),
    );
    expect(lain).toBe(true);
    // Somebody on the roof shows what the car is taken to move under; nobody there, what it is cleared of.
    for (const player of [onRoof, undefined]) {
      const judged = (kept: KeptGeometry) => {
        const { refusal, carried, laid } = planSettling(
          inventory,
          around({ over: { player: () => player } }),
          { vehicleId: id, after: fittingsWith(stage, PLACE), blockSize: s },
          kept,
        );
        return { refusal, carried, laid };
      };
      const whole = new Dropping(-1);
      const fresh = judged(whole);
      expect(fresh).toEqual({ refusal: undefined, carried: undefined, laid: undefined });
      for (let cut = 0; cut < whole.asked; cut++) {
        const kept = new Dropping(cut);
        expect(judged(kept), `dropped at ${cut}`).toEqual(fresh);
        expect(judged(kept), `judged again after a drop at ${cut}`).toEqual(fresh);
      }
    }
  });

  it('is refused while the ground is not there to read, or too steep to hold it', () => {
    const stage = car([PLACE]);
    const [hole] = [placeOf(stage, HOLE)];
    expect(putting(stage, PLACE, { over: { loaded: (x, z) => !(x === hole[0] && z === hole[2]) } }).refusal).toBe(
      unheld,
    );
    expect(putting(stage, PLACE, { over: { ground: (x) => x } }).refusal).toBe(unheld);
  });
});

describe('a car coming off its last wheel', () => {
  /** The cell of the floor row under the middle of the car. */
  const belly = (stage: Car): Vec3 => {
    const [[x, , z], [a, , c]] = [placeOf(stage, 'front_wheel_near'), placeOf(stage, 'rear_wheel_far')];
    return [Math.floor((x + a) / 2), ROW, Math.floor((z + c) / 2)];
  };

  it('does not come down from under somebody on a part the job takes off', () => {
    const stage = car(ON_ONE);
    const { inventory, id } = stage;
    const wheel = livePartBoxes(registry, inventory.vehicles.get(id)!, new Map()).get(PLACE)!;
    const frame = buildFramePose(inventory.vehicles, s, id);
    const points = wheel.pieces.flatMap(({ vertices }) => vertices.map((vertex) => applyPose(frame, vertex)));
    // The tyre's outer face stands proud of the body, so its highest point there is clear of what stays on the car.
    const outer = Math.min(...points.map(([across]) => across));
    const [x, top, z] = points.filter(([a]) => a < outer + 0.001).sort((a, b) => b[1] - a[1])[0]!;
    // A speck of a body, so it is on the tyre and nowhere near what stays on the car.
    const onTyre: Body = {
      pos: [x / s, (top + 0.01) / s, z / s],
      vel: [0, 0, 0],
      halfWidth: 0.01,
      height: 0.02,
      onGround: true,
    };
    expect(taking(stage, PLACE, { over: { player: () => onTyre } }).refusal).toBe(inTheWay.player);
  });

  /** Opposite hubs a metre up and on the floor, with ground halfway between everywhere else. */
  const terracesUnder = ({ inventory, id }: Car): SettleSurroundings['ground'] => {
    const frame = buildFramePose(inventory.vehicles, s, id);
    const hubsAt = ['front_wheel_near', 'front_wheel_far', 'rear_wheel_near', 'rear_wheel_far'].map((place) =>
      applyPose(frame, inventory.vehicles.get(id)!.sites.find((site) => site.id === place)!.at),
    );
    const floor = ROW * s;
    return (x, z) => {
      const under = hubsAt.findIndex(([a, , c]) => Math.abs(x - a) < 0.2 && Math.abs(z - c) < 0.2);
      if (under < 0) {
        return floor + 0.5;
      }
      return under === 0 || under === 3 ? floor + 1 : floor;
    };
  };

  it('is not let down on ground too uneven under its hubs to hold it', () => {
    const stage = car(ON_ONE);
    expect(taking(stage, PLACE, { over: { ground: terracesUnder(stage) } }).refusal).toBe(unheld);
  });

  it('is judged on the ground and furniture as they are then, its shapes kept from before', () => {
    const stage = car(ON_ONE);
    const kept = new KeptGeometry();
    const after = fittingsWithout(stage, PLACE);
    const judged = (world: World = {}) =>
      planSettling(stage.inventory, around(world), { vehicleId: stage.id, after, blockSize: s }, kept).refusal;
    expect(judged()).toBeUndefined();
    expect(judged({ over: { ground: terracesUnder(stage) } })).toBe(unheld);
    expect(judged({ furniture: [belly(stage)] })).toBe(inTheWay.other);
    expect(judged()).toBeUndefined();
  });

  it('does not come down through furniture it already reaches over', () => {
    const stage = car(ON_ONE);
    expect(taking(stage, PLACE).refusal).toBeUndefined();
    expect(taking(stage, PLACE, { furniture: [belly(stage)] }).refusal).toBe(inTheWay.other);
  });

  it('does not come down into a rock it is already partly over', () => {
    const stage = car(ON_ONE);
    expect(taking(stage, PLACE, { blocks: [belly(stage)] }).refusal).toBe(inTheWay.other);
  });

  it('does not come down onto a ramp that rises into it', () => {
    const stage = car(ON_ONE);
    const [x, y, z] = belly(stage);
    const ramp = { x, y, z, rises: [0, 0, 1, 1], diagonal: 0, raised: 1 } as const;
    const over = { slopes: (a: number, b: number, c: number) => (a === x && b === y && c === z ? ramp : undefined) };
    expect(taking(stage, PLACE, { over }).refusal).toBe(inTheWay.other);
  });
});
