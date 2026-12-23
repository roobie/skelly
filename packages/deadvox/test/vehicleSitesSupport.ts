import type { Inventory, Item } from '@skelly/engine/inventory';
import type { TankPourAction } from '@skelly/presentation/internal/ui/tankPours.ts';
import { vehicleSiteSource, vehicleSites } from '@skelly/presentation/internal/ui/vehicleSites.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { scale } from './snapshotTestSupport.ts';

type Source = Parameters<typeof vehicleSiteSource>[0];

/** A command owner that offers nothing, for reads of a build that no body is working on. */
const noService: Source['crafting'] = {
  previewPartService: () => undefined,
  previewVehicleWork: () => undefined,
  options: () => [],
};

/** A vehicle's work sites and heading, as the Work on screen's producer gives them. */
export const listedVehicle = (
  inventory: Inventory,
  vehicleId: number,
  {
    crafting = noService,
    reach = () => ({ entries: [] }) as unknown as ReturnType<Source['reach']>,
    pours = () => [] as TankPourAction[],
  }: {
    crafting?: Source['crafting'];
    reach?: Source['reach'];
    pours?: (tank: Item) => readonly TankPourAction[];
  } = {},
) => {
  const producer = vehicleSites(
    vehicleSiteSource({ inventory, reach, clock: BASE_CLOCK, crafting }, { blockSize: scale.blockSize, pours }),
  );
  const target = { kind: 'vehicle' as const, id: vehicleId };
  return { name: producer.name(target), sites: producer.sites(target) };
};
