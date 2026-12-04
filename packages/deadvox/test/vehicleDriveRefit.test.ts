import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { carModelOf } from '../src/debug/driveSpike/carModel.ts';
import { GROUND_BLOCK } from './driveSpikeSupport.ts';
import { createRuntime, registry } from './snapshotTestSupport.ts';

const pile = { kind: 'pile' as const, pos: [0, GROUND_BLOCK + 1, 0] as [number, number, number] };

describe('refitting a drive part', () => {
  it('drives a wheel again once its stripped strut is fitted back', () => {
    const { inventory } = createRuntime(undefined, false, undefined, { registry });
    const id = inventory.registerVehicle({
      placementKey: 'refit.hatchback',
      blueprint: 'hatchback',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    const vehicle = () => inventory.vehicles.get(id)!;
    const drivenWheels = () => carModelOf(registry, vehicle()).wheels.filter(({ leg }) => leg !== undefined).length;
    const driven = drivenWheels();
    expect(driven).toBeGreaterThan(0);

    const strut = vehicle().fittings.find(
      (fitting) => fitting.drive !== undefined && fitting.item.type.includes('strut'),
    )!;
    // Everything that rests on the strut, nearest the strut last, so each part comes out before what holds it.
    const parts = [strut];
    for (const held of parts) {
      parts.push(...vehicle().fittings.filter(({ supportedBy }) => supportedBy.includes(held.id)));
    }
    parts.reverse();
    for (const fitted of parts) {
      const request = {
        vehicleId: id,
        fittingId: fitted.id,
        itemUid: fitted.item.uid,
        placement: copyVehicleWorkPlacement(fitted),
      };
      expect(inventory.vehicleTransfer({ ...request, kind: 'remove', output: pile })).toBeUndefined();
    }
    expect(drivenWheels()).toBeLessThan(driven);

    for (const fitted of parts.toReversed()) {
      const request = {
        vehicleId: id,
        fittingId: fitted.id,
        itemUid: fitted.item.uid,
        placement: copyVehicleWorkPlacement(fitted),
      };
      expect(inventory.vehicleTransfer({ ...request, kind: 'install' })).toBeUndefined();
    }
    expect(drivenWheels()).toBe(driven);
  });
});
