/**
 * What a look takes of a vehicle is the part's own shape, not the bounds of its turned boxes: a raised lid, a tilted
 * car and the kit on it are passed by where they are not.
 */

import { pickInteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import { applyPose, composePoses, IDENTITY_POSE, type RigidPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { reachTuning } from '@skelly/engine/sim';
import { VehicleParts } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { beforeAll, describe, expect, it } from 'vitest';
import { near, parkedFixture, registry as rackRegistry, slot } from './stowedKitSupport.ts';
import { registry, scale } from './vehicleDriveReplaySupport.ts';
import { carGame, run } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

const s = scale.blockSize;

/** A roll about the world's x axis, through `about` in metres. */
const rolled = (radians: number, about: Readonly<Vec3>): RigidPose => {
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const rotation: RigidPose['rotation'] = [1, 0, 0, 0, cos, -sin, 0, sin, cos];
  const moved = applyPose({ rotation, translation: [0, 0, 0] }, [...about]);
  return { rotation, translation: [about[0] - moved[0], about[1] - moved[1], about[2] - moved[2]] };
};

const centreOf = ({ min, max }: ModelBox): Vec3 => [0, 1, 2].map((i) => (min[i]! + max[i]!) / 2) as Vec3;

/**
 * A saloon with its bonnet up, and a standing player's look at its battery from beside the wing on the battery's side.
 * `roll` tilts the car and the player's look with it, so the same look meets the same parts.
 */
const atTheRaisedBonnet = (roll: number) => {
  const game = carGame('saloon');
  const { session, inventory, id } = game;
  run(game, () => inventory.vehicles.stands(id));
  if (session.operateVehiclePart(id, 'bonnet')) {
    throw new Error('The bonnet did not open');
  }
  run(game, () => inventory.vehicles.get(id)!.fittings.find(({ id: each }) => each === 'bonnet')!.open === true);
  run(game, () => inventory.vehicles.stands(id));

  const parts = session.vehicleParts.partsOf(id);
  const all = parts.flatMap(({ boxes }) => boxes);
  const low = Math.min(...all.map(({ min }) => min[2]));
  const high = Math.max(...all.map(({ max }) => max[2]));
  const box = parts.find(({ fittingId }) => fittingId === 'battery')!.boxes[0]!;
  // The top of the battery, which is what shows from above.
  const battery: Vec3 = [centreOf(box)[0], box.max[1] - 0.005, centreOf(box)[2]];
  const side = battery[2] > (low + high) / 2 ? 1 : -1;
  const ground = Math.min(...all.map(({ min }) => min[1]));
  // Toward the nose from the battery and out past the wing.
  let eye: ReturnType<typeof applyPose> = [
    battery[0] + 0.6,
    ground + session.playerEyeHeightMetres,
    battery[2] + side * 0.8,
  ];
  let aim: ReturnType<typeof applyPose> = battery;
  if (roll !== 0) {
    const tilt = rolled(roll, [battery[0], ground, (low + high) / 2]);
    const carried = inventory.vehicles.carried(id)?.pose ?? IDENTITY_POSE;
    inventory.vehicles.carry(id, { pose: composePoses(tilt, carried), moving: false });
    [eye, aim] = [applyPose(tilt, eye), applyPose(tilt, aim)];
  }
  return pickInteractionTarget({
    inventory,
    entities: inventory.entities,
    origin: eye.map((value) => value / s) as Vec3,
    direction: aim.map((value, i) => value - eye[i]!) as Vec3,
    maxDistance: reachTuning(registry).useReachMetres / s,
    blockSize: s,
    worldSeed: 1,
    isSolid: () => false,
    isOpaque: () => false,
    hasModel: () => false,
    vehicleParts: session.vehicleParts.partsOf(id),
  });
};

describe('a look at a vehicle meets the part it sees', () => {
  it('passes beside a raised bonnet to the battery under it', () => {
    expect(atTheRaisedBonnet(0)).toMatchObject({ kind: 'vehicle', fittingId: 'battery' });
  });

  it('does so on a tilted car', () => {
    expect(atTheRaisedBonnet(0.2)).toMatchObject({ kind: 'vehicle', fittingId: 'battery' });
  });

  it('meets stowed kit on a tilted car only where the kit is', () => {
    const { inventory, id } = parkedFixture();
    const parts = VehicleParts.of(rackRegistry, inventory.vehicles, s);
    const pivot = centreOf(parts.boxesOf(id)[0]!);
    inventory.vehicles.carry(id, { pose: rolled(0.5, pivot), moving: false });
    const rack = parts.partsOf(id).find(({ fittingId }) => fittingId === near.id)!;
    const kit = rack.stowed.find((stowed) => stowed.slot === slot.id)!;
    const bounds = kit.boxes[0]!;
    // Along the axis the car rolled about, so the bounds' corner stays clear of the box that turned inside them.
    const alongX = ([, y, z]: Readonly<Vec3>) =>
      pickInteractionTarget({
        inventory,
        entities: inventory.entities,
        origin: [(bounds.min[0] - 0.5) / s, y / s, z / s],
        direction: [1, 0, 0],
        maxDistance: 4 / s,
        blockSize: s,
        worldSeed: 1,
        isSolid: () => false,
        isOpaque: () => false,
        hasModel: () => false,
        // The rack's own boxes left out, so only the kit can be met.
        vehicleParts: [{ ...rack, boxes: [], ownBoxes: [], stowed: [{ ...kit }] }],
      });

    expect(alongX(centreOf(bounds))).toMatchObject({ kind: 'vehicle', slot: slot.id });
    expect(alongX([0, bounds.max[1] - 0.005, bounds.max[2] - 0.005])).toBeUndefined();
  });
});
