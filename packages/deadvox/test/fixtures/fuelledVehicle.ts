/** A parked vehicle registered with fuel in it, as a placement in a layout gives it: what a test drives. */

import type { Inventory } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';

/** The blueprint's fuel tanks, each holding `litres` of its engine's fuel, or full. */
export const tankLiquids = (inventory: Inventory, blueprint: string, litres?: number) => {
  const { registry } = inventory;
  const parts = registry.vehicleBlueprints.get(blueprint)!.fittings.map((fitting) => ({
    id: fitting.id,
    def: registry.items.get(fitting.part)!,
  }));
  const liquid = parts.find(({ def }) => def.vehicle?.engine)?.def.vehicle?.engine?.fuel;
  // A tank with nothing in it is left as the factory leaves it: a placement holds no empty fill.
  if (!liquid || litres === 0) {
    return {};
  }
  return Object.fromEntries(
    parts
      .filter(({ def }) => def.vehicle?.capabilities.includes('fuel'))
      .map(({ id, def }) => [
        id,
        {
          liquid,
          volumeMicrolitres: litres === undefined ? def.vessel!.capacityMicrolitres : Math.round(litres * 1_000_000),
        },
      ]),
  );
};

export const registerFuelled = (
  inventory: Inventory,
  spec: { blueprint: string; placementKey: string; origin: Vec3; facing: 'n' | 'e' | 's' | 'w' },
  {
    litres,
    absent = [],
    charge,
  }: {
    litres?: number | undefined;
    absent?: readonly string[] | undefined;
    charge?: Readonly<Record<string, number>> | undefined;
  } = {},
): number =>
  inventory.registerVehicle(spec, absent, {
    liquids: tankLiquids(inventory, spec.blueprint, litres),
    ...(charge && { charge }),
  });
