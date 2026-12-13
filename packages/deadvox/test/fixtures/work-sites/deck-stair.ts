import type { SiteSpec } from '../../../mods/skelly.deadvox.work-sites/site-kit.ts';

export const spec: SiteSpec = {
  id: 'fixture_deck_stair',
  brief: 'fixture_brief',
  usage: ['Industrial'],
  tier: 'Tier1',
  styles: ['fixture_block'],
  storeys: [
    {
      id: 'ground',
      height: 6,
      stair: { climb: 'e' },
      rooms: { hall: [2, 2] },
      // biome-ignore format: a plan reads as its grid.
      plan: [
        '#################',
        '#__.............#',
        '#__.............#',
        '#__sssssss......#',
        '#__sssssss......#',
        '#################',
      ],
    },
    {
      id: 'upper',
      // biome-ignore format: a plan reads as its grid.
      plan: [
        '#################',
        '#***************#',
        '#*##########****#',
        '#*#ssssss__o****#',
        '#*#ssssss__o****#',
        '#################',
      ],
    },
  ],
  entrance: [2, 2],
};
