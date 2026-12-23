import { applyPose } from '@skelly/engine/vehicles';
import { facingYaw, vehicleDrawing } from '@skelly/presentation/internal/render/vehicles.ts';
import { describe, expect, it } from 'vitest';
import { carriedAbout } from './parkedPoseSupport.ts';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';

describe("a vehicle drawing's opening side", () => {
  it('is the side the viewer stands at, wherever the build has been carried', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle({
      placementKey: 'facing',
      blueprint: 'hatchback',
      origin: [0, 11, 0],
      facing: 'n',
    });
    const drawn = vehicleDrawing(registry, id, inventory.vehicles.get(id)!, scale.blockSize);
    const beside: [number, number, number] = [4, 6, 1];
    const carried = carriedAbout([0, 6, 0], { yaw: 2, by: [30, 0, -12] });

    expect(facingYaw(drawn, applyPose(carried, beside), carried)).toBeCloseTo(facingYaw(drawn, beside, undefined));
  });
});
