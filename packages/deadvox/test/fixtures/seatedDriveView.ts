/** The real debug drive view over a player sitting at the wheel of a car that stands still. */

import { playerTuning } from '@skelly/engine/sim';
import type { DebugHooks } from '@skelly/presentation/debug';
import { DriveLook } from '@skelly/presentation/vehicles';
import { createDriveDebugView } from '../../src/debug/driveView/driveView.ts';
import { baseRegistry } from '../baseRegistry.ts';

export const seatedDriveView = () => {
  const registry = baseRegistry();
  const { lookSensitivityRadiansPerPixel: radiansPerPixel } = playerTuning(registry).aim;
  const still = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
  const session = { seated: true };
  const driveLook = new DriveLook(radiansPerPixel);
  const view = createDriveDebugView({
    engine: { registry, config: { scale: { blockSize: 0.5 } } },
    sim: { time: 0 },
    seat: {
      get occupied() {
        return session.seated ? { vehicleId: 1, fittingId: 'wheel' } : undefined;
      },
      place: { hips: [0, 0, 0] },
      driverOf: () => 'wheel',
    },
    inventory: { vehicles: { get: () => ({}) } },
    drive: { view: () => ({ from: still, pose: still, share: 1, velocity: { x: 0, y: 0, z: 0 } }) },
    driveLook,
  } as unknown as DebugHooks);
  return { view, session, driveLook, radiansPerPixel };
};
