// What the farmstead stands besides the trades' and homes' own buildings: its two barns with their briefs, and the
// gravel its yard lays in the open ground in place of the land's grass. One curated patch, six metres square, is placed
// side by side to cover it; see `holdout-farmstead.libsonnet`, `gravel`. A cell is half a metre.
// The stock pen is an electric fence someone ran and left: no grid reaches it, one panel is missing, and its panels and
// energiser are the player's to carry off, its gate to use where it stands or take apart; see
// `packages/deadvox/docs/electricity.md`, "Electric fence".
import { briefs, sites } from './farm-barns.ts';

/** One course of the stock pen: the north side as given, the ends, and the gated south side with its gap. */
const penCourse = (north: string): string[] => [
  north,
  ...Array.from({ length: 7 }, () => 'Q............Q'),
  'QPPPPGGPPPP...',
];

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
    {
      id: 'farm_fence_pen',
      lootContext: { usage: [], tier: 'Tier1' },
      size: [14, 5, 9],
      palette: {
        '.': 'air',
        d: 'dirt',
        E: { furniture: 'fence_energiser', facing: 's' },
        P: { furniture: 'fence_panel' },
        G: { furniture: 'fence_gate' },
        // Turned along the pen's ends.
        Q: { furniture: 'fence_panel', facing: 'e' },
      },
      layers: [
        Array.from({ length: 9 }, () => 'dddddddddddddd'),
        penCourse('EPPPPPPPPPPPPQ'),
        penCourse('EPPPPPPPPPPPPQ'),
        penCourse('EPPPPPPPPPPPPQ'),
        // The panels and gate stand above the energiser.
        penCourse('.PPPPPPPPPPPPQ'),
      ],
    },
  ],
};
