// A work site whose ground room holds a thing taller than the room, under its roof.
import type { SiteSpec } from '../../../mods/skelly.deadvox.work-sites/site-kit.ts';

export const spec: SiteSpec = {
  id: 'fixture_pierced_roof',
  brief: 'fixture_brief',
  usage: ['Industrial'],
  tier: 'Tier1',
  styles: ['work_site_block'],
  legend: { B: { thing: { furniture: 'site_scaffold_bay' }, tall: 6 } },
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
  ],
  entrance: [2, 2],
};
