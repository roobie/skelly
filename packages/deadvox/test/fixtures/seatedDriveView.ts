/** The real debug drive view over a player sitting at the wheel of a car that stands still. */

import { Inventory } from '@skelly/engine/inventory';
import { playerTuning } from '@skelly/engine/sim';
import { BlockEntities } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import { DriveLook } from '@skelly/presentation/vehicles';
import { createDriveDebugView } from '../../src/debug/driveView/driveView.ts';
import { baseRegistry } from '../baseRegistry.ts';
import { registerFuelled } from './fuelledVehicle.ts';

export const seatedDriveView = () => {
  const registry = baseRegistry();
  const { lookSensitivityRadiansPerPixel: radiansPerPixel } = playerTuning(registry).aim;
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  // A cab with each part a look can aim at: a steering wheel, pedals and gauges.
  const car = registerFuelled(inventory, {
    blueprint: 'military_cargo_truck',
    placementKey: 'car',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const still = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
  const session = { seated: true };
  const driveLook = new DriveLook(radiansPerPixel);
  const view = createDriveDebugView({
    engine: { registry, config: { scale: { blockSize: 0.5 } } },
    sim: { time: 0 },
    seat: {
      get occupied() {
        return session.seated ? { vehicleId: car, fittingId: 'wheel' } : undefined;
      },
      place: { hips: [0, 0, 0] },
      driverOf: () => 'wheel',
    },
    inventory,
    drive: { view: () => ({ from: still, pose: still, share: 1, velocity: { x: 0, y: 0, z: 0 } }) },
    driveLook,
  } as unknown as DebugHooks);
  return { view, session, driveLook, radiansPerPixel };
};
