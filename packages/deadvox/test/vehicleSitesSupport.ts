import type { Inventory } from '@skelly/engine/inventory';
import { vehicleSiteSource, vehicleSites } from '@skelly/presentation/internal/ui/vehicleSites.ts';
import { scale } from './snapshotTestSupport.ts';

type Source = Parameters<typeof vehicleSiteSource>[0];

/** A command owner that offers nothing, for reads of a build that no body is working on. */
export const noService: Source['crafting'] = {
  previewPartService: () => undefined,
  previewVehicleWork: () => undefined,
  vehicleCargoOffers: () => [],
  vehicleEmptyCargo: () => [],
  vehicleFitOptions: () => ({ fits: [], nearMisses: [] }),
  vehicleFitSpares: () => [],
  options: () => [],
};

/** A vehicle's work sites, heading, line and redraw state, as the Work on screen's producer gives them. */
export const listedVehicle = (
  inventory: Inventory,
  vehicleId: number,
  { crafting = noService }: { crafting?: Source['crafting'] } = {},
) => {
  const producer = vehicleSites(vehicleSiteSource({ inventory, crafting }, { blockSize: scale.blockSize }));
  const target = { kind: 'vehicle' as const, id: vehicleId };
  return {
    name: producer.name(target),
    sites: producer.sites(target),
    status: producer.status!(target),
    drawState: producer.drawState(target),
  };
};
