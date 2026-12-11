// A work site whose ground room holds a thing taller than the room, under the upper storey's floor.
import type { SiteSpec } from '../../../mods/skelly.deadvox.work-sites/site-kit.ts';

export const spec: SiteSpec = {
  id: 'fixture_pierced_slab',
  brief: 'fixture_brief',
  usage: ['Industrial'],
  tier: 'Tier1',
  styles: ['work_site_block'],
  legend: { B: { thing: { furniture: 'site_scaffold_bay' }, tall: 8 } },
  storeys: [
    {
      id: 'ground',
      rooms: { hall: [2, 2] },
      // biome-ignore format: a plan reads as its grid.
      plan: [
        '##########',
        '#........#',
        '#........#',
        '#.BBBB...#',
        '#.BBBB...#',
        '##########',
      ],
    },
    {
      id: 'upper',
      // biome-ignore format: a plan reads as its grid.
      plan: [
        '##########',
        '#........#',
        '#........#',
        '#........#',
        '#........#',
        '##########',
      ],
    },
  ],
  entrance: [2, 2],
};
