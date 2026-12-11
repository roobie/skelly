// A work site whose flight climbs to an upper storey left open round a railed well: the landing has a roof and no walls.
import type { SiteSpec } from '../../../mods/skelly.deadvox.work-sites/site-kit.ts';

export const spec: SiteSpec = {
  id: 'fixture_open_stair_head',
  brief: 'fixture_brief',
  usage: ['Industrial'],
  tier: 'Tier1',
  styles: ['work_site_block'],
  storeys: [
    {
      id: 'ground',
      height: 6,
      stair: { climb: 'e' },
      rooms: { hall: [2, 2] },
      // biome-ignore format: a plan reads as its grid.
      plan: [
        '###########',
        '#__.......#',
        '#__.......#',
        '#__sssssss#',
        '#__sssssss#',
        '###########',
      ],
    },
    {
      id: 'upper',
      legend: { r: { block: 'walls', role: 'shell', tall: 2 } },
      // biome-ignore format: a plan reads as its grid.
      plan: [
        '###########',
        '#*********#',
        '#*rrrrrrr*#',
        '#*rssssss_#',
        '#*rssssss_#',
        '###########',
      ],
    },
  ],
  entrance: [2, 2],
};
