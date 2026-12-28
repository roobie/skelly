/**
 * A made-up build with observation instruments, authored from shipped parts found by what their content says: a root,
 * an instrument on it, the same instrument mirrored, and one resting on a part that swings.
 */

import type { ContentSource } from '@skelly/engine/content';
import type { ObservationDef } from '@skelly/engine/internal/core/schema/items.ts';
import { Inventory } from '@skelly/engine/inventory';
import { driverSeatOf } from '@skelly/engine/vehicles';
import { BlockEntities } from '@skelly/engine/world';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';

const shipped = baseRegistry();
const [swinging] = [...shipped.items.values()].filter(
  (item) => item.vehicle?.opening && item.model && shipped.models.get(item.model),
);
const [root] = [...shipped.vehicleBlueprints.values()].flatMap((blueprint) =>
  blueprint.fittings.filter(({ supportedBy }) => supportedBy.length === 0),
);
if (!(swinging && root)) {
  throw new Error('The fixture content has no vehicle part that swings, or no root');
}
const rootItem = shipped.items.get(root.part)!;

/** Forward and a little down, turned outward toward the near side: lopsided, so a mirrored copy cannot pass for it. */
export const SIDE_OPTIC = {
  id: 'glass',
  centre: [-0.1, 0.05, 0.12],
  direction: [-0.6, 0, 0.8],
  up: [0, 1, 0],
  field: { horizontalDegrees: 60, verticalDegrees: 20 },
  eyeWithinMetres: 1,
} as const satisfies ObservationDef;

export const SCOPE_PART = 'fixture_observation_scope';
export const BUILD = 'fixture_observation_build';

/** A shipped build with a driver's seat, its root and that seat's hips. */
const [driven] = [...shipped.vehicleBlueprints.values()].flatMap((blueprint) => {
  const inventory = new Inventory(shipped, undefined, new BlockEntities(shipped, 1));
  const id = inventory.registerVehicle({
    blueprint: blueprint.id,
    placementKey: 'observation.probe',
    origin: [0, 1, 0],
    facing: 'n',
  });
  const seat = driverSeatOf(shipped, inventory.vehicles.get(id)!);
  const top = blueprint.fittings.find(({ supportedBy }) => supportedBy.length === 0);
  return seat && top ? [{ blueprint, hips: seat.hips, top: top.id }] : [];
});
if (!driven) {
  throw new Error('The fixture content has no build with a driver seat');
}
const [hipX, hipY, hipZ] = driven.hips;

/** That build with two instruments ahead of its driver and above, one either side. */
export const DRIVEN = 'fixture_observation_driven';
/** Where those instruments' own apertures are, as the driver's eye finds them. */
export const AHEAD = ['ahead_near', 'ahead_off'] as const;

export const source: ContentSource = {
  source: 'observation-fixture.json',
  data: {
    items: [{ ...rootItem, id: SCOPE_PART, vehicle: { ...rootItem.vehicle!, observation: [SIDE_OPTIC] } }],
    vehicleBlueprints: [
      {
        id: BUILD,
        name: 'Fixture build',
        fittings: [
          { id: 'root', part: root.part, at: [0, 1, 0], supportedBy: [] },
          { id: 'near', part: SCOPE_PART, at: [-0.5, 2, 1], supportedBy: ['root'] },
          { id: 'off', part: SCOPE_PART, at: [0.5, 2, 1], mirror: true, supportedBy: ['root'] },
          { id: 'door', part: swinging.id, at: [-1, 1, 0], supportedBy: ['root'] },
          { id: 'on_door', part: SCOPE_PART, at: [-1.2, 1.5, 0.5], supportedBy: ['door'] },
        ],
      },
      {
        id: DRIVEN,
        name: 'Fixture driven build',
        fittings: [
          ...driven.blueprint.fittings,
          ...AHEAD.map((id, i) => ({
            id,
            part: SCOPE_PART,
            at: [hipX + (i === 0 ? -0.2 : 0.2), hipY + 0.8, hipZ + 0.6] as [number, number, number],
            ...(i === 0 ? {} : { mirror: true as const }),
            supportedBy: [driven.top],
          })),
        ],
      },
    ],
  },
};

export const registry = baseRegistryWith([source]);
