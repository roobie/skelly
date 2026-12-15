import { boundsOf, boxCorners } from '@skelly/engine/internal/core/vehiclePose.ts';
import { livePartBoxes, shutPartBoxes } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { passageBlocked, type SeatRoute } from '@skelly/engine/internal/core/vehicleRoute.ts';
import { clearOf } from '@skelly/engine/internal/game/playerSeat.ts';
import type { Vec3 } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { describe, expect, it } from 'vitest';
import { createPlayerBody } from './playerFixture.ts';
import { scale } from './snapshotTestSupport.ts';
import { near, parkedFixture, registry } from './stowedKitSupport.ts';

const BODY_METRES = 0.6;

/** A route through the passage `footprint` in the build's own frame, whatever door or seat it belongs to. */
const routeThrough = (vehicleId: number, footprint: ModelBox, along: 0 | 2 = 2): SeatRoute => ({
  vehicleId,
  opening: near.id,
  footprint,
  along,
  passage: [],
  centre: [0, 0, 0],
  outward: [1, 0, 0],
  span: [0, 0, 1],
  halfSpan: 1,
});

const blockedBy = (fixture: ReturnType<typeof parkedFixture>, footprint: ModelBox, along: 0 | 2 = 2): boolean =>
  passageBlocked(registry, fixture.inventory.vehicles, scale.blockSize, {
    route: routeThrough(fixture.id, footprint, along),
    bodyMetres: BODY_METRES,
    solidExceptVehicle: () => false,
  });

describe('a seat passage the build itself may obstruct', () => {
  it('is clear where only the parts stand as the build is shut, and blocked by a part swung across it, then clear again', () => {
    const fixture = parkedFixture();
    const { vehicles } = fixture.inventory;
    const shut = shutPartBoxes(registry, fixture.vehicle()).get(near.id)!;
    vehicles.setOpen(registry, fixture.id, near.id, true);
    const swung = livePartBoxes(registry, fixture.vehicle())
      .get(near.id)!
      .boxes.filter((box) => !shut.some((rest) => rest.min.every((v, axis) => Math.abs(v - box.min[axis]!) < 1e-3)));
    expect(swung.length, 'the open part moved a box').toBeGreaterThan(0);
    const volume = ({ min, max }: ModelBox): number =>
      [0, 1, 2].reduce((all, axis) => all * (max[axis]! - min[axis]!), 1);
    const across = swung.reduce((a, b) => (volume(b) > volume(a) ? b : a));

    expect(blockedBy(fixture, across), 'swung across').toBe(true);
    vehicles.setOpen(registry, fixture.id, near.id, false);
    expect(blockedBy(fixture, across), 'shut again').toBe(false);
    expect(blockedBy(fixture, boundsOf(shut.flatMap(boxCorners))), 'its own frame, shut').toBe(false);
  });

  it('is blocked by a panel across its whole width and height though only half its depth, and clear once the panel is shut', () => {
    const fixture = parkedFixture();
    const { vehicles } = fixture.inventory;
    const shut = shutPartBoxes(registry, fixture.vehicle()).get(near.id)!;
    vehicles.setOpen(registry, fixture.id, near.id, true);
    const panel = livePartBoxes(registry, fixture.vehicle())
      .get(near.id)!
      .boxes.filter((box) => !shut.some((rest) => rest.min.every((v, axis) => Math.abs(v - box.min[axis]!) < 1e-3)))
      .reduce((a, b) => {
        const size = ({ min, max }: ModelBox): number => max[0]! - min[0]! + (max[1]! - min[1]!) + (max[2]! - min[2]!);
        return size(b) > size(a) ? b : a;
      });
    const lengths = [0, 1, 2].map((axis) => panel.max[axis]! - panel.min[axis]!);
    const depth = lengths.indexOf(Math.min(...lengths));
    const along = depth === 0 ? 2 : 0;
    // A passage defined from the panel's cross-section, twice as deep as the panel is thick, so the panel fills half.
    const passage: ModelBox = {
      min: [...panel.min],
      max: panel.max.map((v, axis) => (axis === depth ? panel.min[axis]! + 2 * lengths[axis]! : v)) as Vec3,
    };

    expect(blockedBy(fixture, passage, along), 'swung across half the depth').toBe(true);
    vehicles.setOpen(registry, fixture.id, near.id, false);
    expect(blockedBy(fixture, passage, along), 'shut again').toBe(false);
  });

  it('is blocked by kit stowed across it, and clear once the kit is taken out', () => {
    const fixture = parkedFixture();
    const { kit } = livePartBoxes(registry, fixture.vehicle()).get(near.id)!;
    expect(kit.length, 'kit is stowed').toBeGreaterThan(0);
    const across = boundsOf(kit.flatMap(boxCorners));

    expect(blockedBy(fixture, across), 'stowed').toBe(true);
    expect(fixture.inventory.move(fixture.kitIn(near.id), { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(blockedBy(fixture, across), 'taken out').toBe(false);
  });
});

describe('the way out of a seat', () => {
  const body = createPlayerBody(scale, 0, 1, 0);
  const box = (from: number, to: number): { min: Vec3; max: Vec3 } => ({ min: [from, 0, -5], max: [to, 4, 5] });
  const reached = (boxes: { min: Vec3; max: Vec3 }[], limit: number): number[] =>
    [...clearOf(body, { from: [0, 0, 0], direction: [1, 0, 0] }, boxes, limit)].map(([x]) => x);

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
