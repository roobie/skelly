import type { ContentSource } from '@skelly/engine/content';
import { baseContentSources } from '../baseContentFiles.ts';

/**
 * The base content a parked vehicle needs and no more: the vehicle packs, the sounds their tyre voices name and the fuel
 * pack's liquids their tanks take, without its items, whose models the subset leaves out.
 */
export const parkedVehicleSources = (): ContentSource[] => {
  const base = baseContentSources();
  const fuel = base.find(({ source }) => source === 'fuel-items.json')!.data as { liquids: unknown };
  return [
    { source: 'fixture-liquids.json', data: { liquids: fuel.liquids } },
    ...base.filter(({ source }) =>
      [
        'vehicles.json',
        'ground-vehicles-sounds.json',
        'inventory.json',
        'sounds-impact.json',
        'natural-sounds.json',
      ].includes(source),
    ),
  ] as ContentSource[];
};
