// What the farmstead stands besides the trades' and homes' own buildings: its two barns with their briefs, and the
// gravel its yard lays in the open ground in place of the land's grass. One curated patch, six metres square, is placed
// side by side to cover it; see `holdout-farmstead.libsonnet`, `gravel`. A cell is half a metre.
import { briefs, sites } from './farm-barns.ts';

export default {
  buildingBriefs: briefs,
  mapPieces: sites.flatMap(({ mapPieces }) => mapPieces),
  mapAssemblies: sites.flatMap(({ mapAssemblies }) => mapAssemblies),
  templates: [
    {
      id: 'farm_gravel_patch',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [12, 1, 12],
      palette: { g: 'gravel' },
      layers: [
        [
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
          'gggggggggggg',
        ],
      ],
    },
  ],
};
