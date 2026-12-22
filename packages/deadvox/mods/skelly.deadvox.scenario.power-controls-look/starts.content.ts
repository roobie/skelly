import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  templates: [
    {
      id: 'power_controls_pad',
      size: [16, 5, 6],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      palette: {
        '.': 'air',
        '=': 'concrete',
        T: { furniture: 'turbo_generator', fixed: true },
        K: { furniture: 'power_controls_load_bank', fixed: true },
        F: { furniture: 'fridge', fixed: true },
        C: {
          furniture: 'battery_charger',
          items: [{ item: 'rechargeable_aa_battery', charge: 0.5, placement: 'container' }],
        },
        L: { furniture: 'electric_lamp', fixed: true },
        // Loose, so the player can move it off its wiring.
        R: { furniture: 'electric_lamp' },
        B: { furniture: 'main_breaker', fixed: true },
      },
      layers: [
        [
          '================',
          '================',
          '================',
          '================',
          '================',
          '================',
        ],
        [
          '........C.......',
          '.TTTT.FF...L.R..',
          '.TTTT.FF........',
          '................',
          '...B...K.K.K....',
          '................',
        ],
        [
          '................',
          '.TTTT.FF...L.R..',
          '.TTTT.FF........',
          '................',
          '...B...K.K.K....',
          '................',
        ],
        [
          '................',
          '.TTTT.FF...L.R..',
          '.TTTT.FF........',
          '................',
          '................',
          '................',
        ],
        [
          '................',
          '......FF........',
          '......FF........',
          '................',
          '................',
          '................',
        ],
      ],
    },
  ],
  layouts: [
    {
      id: 'power_controls_look',
      bounds: { x0: -16, z0: -16, x1: 24, z1: 24 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      hordes: [],
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      buildings: [{ template: 'power_controls_pad', position: [0, 21, 0], rotation: 0 }],
      player: { position: [4, 21.5, -1], bearing: 180 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: 'power_controls_look',
        site: 'power_controls_look',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
      }),
    ),
  ],
};
