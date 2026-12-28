import { aimedInstrument, instrumentsOf, usableFrom } from '@skelly/engine/internal/core/vehicleObservation.ts';
import { applyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { fittingPosesOf } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { Inventory } from '@skelly/engine/inventory';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { BUILD, registry, SIDE_OPTIC } from './observationFixture.ts';

const built = () => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const id = inventory.registerVehicle({
    blueprint: BUILD,
    placementKey: 'observation.fixture',
    origin: [0, 1, 0],
    facing: 'n',
  });
  const instruments = (clocks: ReadonlyMap<string, number> = new Map()) =>
    instrumentsOf(registry, inventory.vehicles.get(id)!, clocks);
  return { inventory, id, instruments };
};

const named = <T extends { readonly fittingId: string }>(list: readonly T[], fittingId: string): T =>
  list.find((entry) => entry.fittingId === fittingId)!;

/** A point or direction to a tolerance, as a list that compares exactly. */
const rounded = (vector: readonly number[]): number[] => vector.map((value) => Math.round(value * 1e9) / 1e9 + 0);

describe('observation instruments of a build', () => {
  it('stand where their part is fitted', () => {
    const near = named(built().instruments(), 'near');
    expect(rounded(near.centre)).toEqual(rounded([-0.5 - 0.1, 2.05, 1.12]));
    expect(rounded(near.direction)).toEqual(rounded(SIDE_OPTIC.direction));
    expect(rounded(near.up)).toEqual(rounded(SIDE_OPTIC.up));
  });

  it('are reflected with a mirrored fitting', () => {
    const off = named(built().instruments(), 'off');
    expect(rounded(off.centre)).toEqual(rounded([0.5 + 0.1, 2.05, 1.12]));
    expect(rounded(off.direction)).toEqual(rounded([0.6, 0, 0.8]));
  });

  it('are carried and turned by the part they rest on', () => {
    const { inventory, id, instruments } = built();
    const shut = named(instruments(), 'on_door');
    const clocks = new Map([['door', 1]]);
    const open = named(instruments(clocks), 'on_door');
    const pose = fittingPosesOf(registry, inventory.vehicles.get(id)!, clocks).get('on_door')!;
    expect(Math.hypot(...open.centre.map((value, axis) => value - shut.centre[axis]!))).toBeGreaterThan(0.01);
    expect(rounded(open.centre)).toEqual(rounded(applyPose(pose, shut.centre as Vec3)));
    expect(rounded(open.direction)).toEqual(
      rounded(applyPose({ rotation: pose.rotation, translation: [0, 0, 0] }, shut.direction as Vec3)),
    );
  });

  it('go with the part that is taken off', () => {
    const { inventory, id, instruments } = built();
    expect(instruments().map(({ fittingId }) => fittingId)).toContain('near');
    const { vehicles } = inventory;
    const vehicle = vehicles.get(id)!;
    const kept = vehicle.fittings.filter((fitting) => fitting.id !== 'near');
    vehicles.replace(registry, id, { ...vehicle, fittings: kept });
    expect(instruments().map(({ fittingId }) => fittingId)).not.toContain('near');
  });

  it('serve only an eye behind them and near enough, ordered from its left', () => {
    const all = built().instruments();
    const eye: Vec3 = [0, 2, 0.6];
    // Facing forward, the near side (-x) is on the right.
    expect(usableFrom(all, eye).map(({ fittingId }) => fittingId)).toEqual(['off', 'near']);
    expect(usableFrom(all, [0, 2, 1.8])).toEqual([]);
    expect(usableFrom(all, [0, 2, -3])).toEqual([]);
  });

  it('are picked by looking toward one, and not by looking elsewhere', () => {
    const eye: Vec3 = [0, 2, 0.6];
    const usable = usableFrom(built().instruments(), eye);
    const toward = (fittingId: string): Vec3 => {
      const offset = named(usable, fittingId).centre.map((value, axis) => value - eye[axis]!);
      return offset.map((value) => value / Math.hypot(...offset)) as Vec3;
    };
    expect(aimedInstrument(usable, { eye, direction: toward('near') })!.fittingId).toBe('near');
    expect(aimedInstrument(usable, { eye, direction: toward('off') })!.fittingId).toBe('off');
    expect(aimedInstrument(usable, { eye, direction: [0, 1, 0] })).toBeUndefined();
  });
});
