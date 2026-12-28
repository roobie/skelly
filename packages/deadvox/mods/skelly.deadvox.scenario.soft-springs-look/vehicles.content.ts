// The shipped saloon on stiffer springs, to drive beside the shipped one. Only this look has it: its strut and beam
// are the shipped parts with no spring stated, so they hang at the shared rate, in another paint.

import { itemPack } from '../../../../tools/content/lib/item-policy.ts';
import groundVehicles from '../../../mods/skelly.ground-vehicles/vehicles.json' with { type: 'json' };

const stiffened: Readonly<Record<string, { readonly id: string; readonly name: string }>> = {
  front_strut: { id: 'stiff_front_strut', name: 'Front strut, stiff' },
  twist_beam: { id: 'stiff_twist_beam', name: 'Twist beam axle, stiff' },
};
const partOf = (part: string): string => stiffened[part]?.id ?? part;

const items = Object.entries(stiffened).map(([part, { id, name }]) => {
  const shipped = groundVehicles.items.find((item) => item.id === part)!;
  const { springCyclesPerSimSecond: _, ...vehicle } = shipped.vehicle! as Record<string, unknown>;
  return { ...shipped, id, name, vehicle };
});

const saloon = groundVehicles.vehicleBlueprints.find((blueprint) => blueprint.id === 'saloon')!;

export default itemPack({
  items,
  vehicleBlueprints: [
    {
      ...saloon,
      id: 'saloon_stiff_springs',
      name: 'Saloon, stiff springs',
      fittings: saloon.fittings.map((fitting) => ({
        ...fitting,
        part: partOf(fitting.part),
        ...('site' in fitting && fitting.site !== undefined && 'provider' in fitting.site
          ? { site: { ...fitting.site, provider: partOf(fitting.site.provider as string) } }
          : {}),
        ...('finish' in fitting && fitting.finish === 'paint-silver' ? { finish: 'paint-red' } : {}),
      })),
    },
  ],
});
