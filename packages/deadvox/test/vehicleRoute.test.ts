import { boundsOf, boxCorners } from '@skelly/engine/internal/core/vehiclePose.ts';
import { livePartBoxes, shutPartBoxes } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { type PassingBody, passageBlocked, type SeatRoute } from '@skelly/engine/internal/core/vehicleRoute.ts';
import { openingShapeOf } from '@skelly/engine/internal/core/vehicleSeat.ts';
import { clearOf } from '@skelly/engine/internal/game/playerSeat.ts';
import type { Vec3 } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { describe, expect, it } from 'vitest';
import { createPlayerBody } from './playerFixture.ts';
import { scale } from './snapshotTestSupport.ts';
import { near, panel, parkedFixture, registry } from './stowedKitSupport.ts';

const WIDTH_METRES = 0.6;
// Short enough to pass under the stowed kit's own height, which the apertures below are cut to.
const BODY: PassingBody = { widthMetres: WIDTH_METRES, heightMetres: 0.3 };

/** A route through the passage `footprint` in the build's own frame, whatever door or seat it belongs to. */
const routeThrough = (vehicleId: number, footprint: ModelBox, depth: 0 | 1 | 2 = 0): SeatRoute => ({
  vehicleId,
  opening: near.id,
  footprint,
  depth,
  along: depth === 0 ? 2 : 0,
  passage: [],
  centre: [0, 0, 0],
  outward: [1, 0, 0],
  span: [0, 0, 1],
  halfSpan: 1,
});

const blockedBy = (fixture: ReturnType<typeof parkedFixture>, footprint: ModelBox, depth: 0 | 1 | 2 = 0): boolean =>
  passageBlocked(registry, fixture.inventory.vehicles, scale.blockSize, {
    route: routeThrough(fixture.id, footprint, depth),
    body: BODY,
    solidExceptVehicle: () => false,
  });

describe('a seat passage the build itself may obstruct', () => {
  it('is clear where only the parts stand as the build is shut, and where the door has swung open and away', () => {
    const fixture = parkedFixture();
    const shut = shutPartBoxes(registry, fixture.vehicle()).get(near.id)!;
    const { bounds, thin } = openingShapeOf(shut)!;

    expect(blockedBy(fixture, bounds, thin), 'shut').toBe(false);
    fixture.inventory.vehicles.setOpen(registry, fixture.id, near.id, true);
    expect(blockedBy(fixture, bounds, thin), 'swung open').toBe(false);
  });

  it('is blocked by a fixed panel across it that reaches out past its footprint, though it stands where it does shut', () => {
    const fixture = parkedFixture('fixture_panelled');
    const { bounds, thin } = openingShapeOf(shutPartBoxes(registry, fixture.vehicle()).get(near.id)!)!;
    const panelBoxes = livePartBoxes(registry, fixture.vehicle()).get(panel.id)!.boxes;

    expect(
      panelBoxes.some(({ min, max }) =>
        [0, 1, 2].some((axis) => min[axis]! < bounds.min[axis]! || max[axis]! > bounds.max[axis]!),
      ),
      'the panel reaches out',
    ).toBe(true);
    expect(blockedBy(fixture, bounds, thin)).toBe(true);
  });

  // The passages below are cut by hand around the stowed kit, a block 0.4 m deep, 0.4 m tall and 1.6 m long, whose
  // length runs along the passage: what the kit leaves free is what the passage is made to extend beyond it.
  describe('with a block stowed across it', () => {
    const KitDepthMetres = 0.4;
    const parked = () => {
      const fixture = parkedFixture();
      const kit = boundsOf(livePartBoxes(registry, fixture.vehicle()).get(near.id)!.kit.flatMap(boxCorners));
      return { fixture, kit };
    };
    /** A passage as tall as the kit and `depthMetres` deep, as long as the kit and `gapMetres` more. */
    const passage = (
      { min, max }: ModelBox,
      { depthMetres, gapMetres }: { depthMetres: number; gapMetres: number },
    ): ModelBox => ({
      min: [min[0], min[1], min[2] - gapMetres],
      max: [min[0] + depthMetres, max[1], max[2]],
    });

    it('is blocked by a block across the whole of it though it fills less than half its depth', () => {
      const { fixture, kit } = parked();

      expect(blockedBy(fixture, passage(kit, { depthMetres: 2.5 * KitDepthMetres, gapMetres: 0 }))).toBe(true);
    });

    it('is blocked where the block leaves a gap narrower than the body, and clear where the gap is wider', () => {
      const { fixture, kit } = parked();
      const depthMetres = KitDepthMetres;

      expect(blockedBy(fixture, passage(kit, { depthMetres, gapMetres: WIDTH_METRES / 2 })), 'narrow').toBe(true);
      expect(blockedBy(fixture, passage(kit, { depthMetres, gapMetres: WIDTH_METRES * 1.5 })), 'wide').toBe(false);
    });

    // A hatch in the roof is passed from above, over the plane of the build's width and length, so the body needs a
    // square of its width there, whatever the build's height.
    it('is blocked as a roof hatch where the block leaves less than the body width beside it, and clear where more', () => {
      const { fixture, kit } = parked();
      const hatch = (gapMetres: number, lengthGapMetres = 0): ModelBox => ({
        min: kit.min,
        max: [kit.max[0] + gapMetres, kit.max[1], kit.max[2] + lengthGapMetres],
      });

      expect(blockedBy(fixture, hatch(WIDTH_METRES / 2), 1), 'narrow').toBe(true);
      expect(blockedBy(fixture, hatch(WIDTH_METRES * 1.5), 1), 'wide').toBe(false);
      // The room beside the block along the passage is wider than the body is tall and narrower than it is wide: only
      // a body that needs a square of its width there is held back.
      const between = (BODY.heightMetres + WIDTH_METRES) / 2;
      expect(blockedBy(fixture, hatch(BODY.heightMetres, between), 1), 'squeezed both ways').toBe(true);
    });

    it('is clear once the block is taken out', () => {
      const { fixture, kit } = parked();
      const across = passage(kit, { depthMetres: KitDepthMetres, gapMetres: 0 });

      expect(blockedBy(fixture, across), 'stowed').toBe(true);
      expect(fixture.inventory.move(fixture.kitIn(near.id), { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(blockedBy(fixture, across), 'taken out').toBe(false);
    });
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
