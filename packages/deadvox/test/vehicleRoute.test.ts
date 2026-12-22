import { boundsOf, boxCorners } from '@skelly/engine/internal/core/vehiclePose.ts';
import { livePartBoxes } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { openingBlocked, openingStanding } from '@skelly/engine/internal/core/vehicleRoute.ts';
import { clearOf } from '@skelly/engine/internal/game/playerSeat.ts';
import type { Vec3 } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { describe, expect, it } from 'vitest';
import { createPlayerBody } from './playerFixture.ts';
import { scale } from './snapshotTestSupport.ts';
import { near, panel, parkedFixture, registry } from './stowedKitSupport.ts';
import { bakeBoxPieces } from './vehicleHullSupport.ts';

bakeBoxPieces(registry);

/** The middle of `box`, a tenth of its size along each axis. */
const core = ({ min, max }: ModelBox): ModelBox => {
  const at = (share: number): Vec3 => min.map((value, axis) => value + (max[axis]! - value) * share) as Vec3;
  return { min: at(0.45), max: at(0.55) };
};

/** Whether an opening whose volume is `box`, given along the build's own axes, is blocked. */
const blockedAt = (
  fixture: ReturnType<typeof parkedFixture>,
  box: ModelBox,
  clocks: ReadonlyMap<string, number> = new Map(),
): boolean =>
  openingBlocked(
    openingStanding(registry, fixture.inventory.vehicles, scale.blockSize, {
      vehicleId: fixture.id,
      volume: {
        origin: [0, 0, 0],
        axes: [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
        box,
      },
      clocks,
    }),
    { vehicleId: fixture.id, solid: () => false, otherBuildOverlaps: () => false },
  );

/** The posed vertices of each of a part's own pieces, one for each of its boxes. */
const posedPieces = (
  fixture: ReturnType<typeof parkedFixture>,
  clocks: ReadonlyMap<string, number> = new Map(),
): (readonly Readonly<Vec3>[])[] => {
  const { pieces, boxes } = livePartBoxes(registry, fixture.vehicle(), clocks).get(near.id)!;
  return pieces.slice(0, boxes.length).map(({ vertices }) => vertices);
};

const doorBounds = (fixture: ReturnType<typeof parkedFixture>): ModelBox => boundsOf(posedPieces(fixture).flat());

describe('an opening volume the build itself may obstruct', () => {
  it('is blocked by the door that stands in it shut, and clear once that door has swung away', () => {
    const fixture = parkedFixture();
    const volume = core(doorBounds(fixture));

    expect(blockedAt(fixture, volume), 'shut').toBe(true);
    fixture.inventory.vehicles.setOpen(registry, fixture.id, near.id, true);
    expect(blockedAt(fixture, volume), 'swung open').toBe(false);
  });

  it('is blocked by a part partway along its swing where it stands neither shut nor open', () => {
    const fixture = parkedFixture();
    const halfway = new Map([[near.id, 0.5]]);
    // The middle of the door's largest box as it stands halfway, small enough to lie within it however it is turned.
    const middles = posedPieces(fixture, halfway).map((posed) => ({
      size: Math.hypot(...[0, 1, 2].map((axis) => posed[7]![axis]! - posed[0]![axis]!)),
      at: [0, 1, 2].map((axis) => posed.reduce((sum, corner) => sum + corner[axis]!, 0) / posed.length) as Vec3,
    }));
    const { at } = middles.reduce((a, b) => (b.size > a.size ? b : a));
    const volume: ModelBox = {
      min: at.map((value) => value - 0.002) as Vec3,
      max: at.map((value) => value + 0.002) as Vec3,
    };
    fixture.inventory.vehicles.setOpen(registry, fixture.id, near.id, true);

    expect(blockedAt(fixture, volume), 'as saved open').toBe(false);
    expect(blockedAt(fixture, volume, halfway), 'on its way').toBe(true);
  });

  it('is blocked by a fixed panel across it, with no part let be', () => {
    const fixture = parkedFixture('fixture_panelled');
    const panelBoxes = livePartBoxes(registry, fixture.vehicle(), new Map()).get(panel.id)!.boxes;

    expect(blockedAt(fixture, core(boundsOf(panelBoxes.flatMap(boxCorners))))).toBe(true);
  });

  it('is blocked by stowed kit, and clear once the kit is taken out', () => {
    const fixture = parkedFixture();
    const { kit } = livePartBoxes(registry, fixture.vehicle(), new Map()).get(near.id)!;
    // The end of the kit farthest from the rack, which only the kit reaches.
    const bounds = boundsOf(kit.flatMap(boxCorners));
    const rack = doorBounds(fixture);
    const axis = [0, 2].find((i) => bounds.min[i]! < rack.min[i]! - 0.1 || bounds.max[i]! > rack.max[i]! + 0.1)!;
    const low = bounds.min[axis]! < rack.min[axis]! - 0.1;
    const volume: ModelBox = {
      min: bounds.min.map((value, i) => (i === axis && !low ? bounds.max[i]! - 0.05 : value)) as Vec3,
      max: bounds.max.map((value, i) => (i === axis && low ? bounds.min[i]! + 0.05 : value)) as Vec3,
    };

    expect(blockedAt(fixture, volume), 'stowed').toBe(true);
    expect(fixture.inventory.move(fixture.kitIn(near.id), { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(blockedAt(fixture, volume), 'taken out').toBe(false);
  });
});

describe('the way out of a seat', () => {
  const body = createPlayerBody(scale, 0, 1, 0);
  const box = (from: number, to: number): [number, number][] => [
    [from, -5],
    [to, -5],
    [to, 5],
    [from, 5],
  ];
  const reached = (plans: [number, number][][], limit: number): number[] =>
    [...clearOf(body, { from: [0, 0, 0], direction: [1, 0, 0] }, plans, limit)].map(([x]) => x);

  it('goes no farther out than the limit, so a long obstruction is not stepped past to the ground beyond', () => {
    const obstruction = box(-1, 8);

    expect(reached([obstruction], 3)).toEqual([]);
  });

  it('ends at the first obstruction after a clear point, not walking on to the ground behind it', () => {
    const clear = reached([box(2, 3)], 6);

    expect(clear.length, 'it walks the clear ground').toBeGreaterThan(0);
    expect(Math.max(...clear) + body.halfWidth, 'and stops at the wall').toBeLessThanOrEqual(2);
  });
});
