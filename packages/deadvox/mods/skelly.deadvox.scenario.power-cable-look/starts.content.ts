import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import power from '../../../mods/skelly.electric-power/electric-power-items.json' with { type: 'json' };

const lootContext = { usage: ['Residential'], tier: 'Tier1' };
// The two sheds need separate grids: one within reach of the pad's cable, one beyond reach of both grids.
const shed = (id: string) => ({
  id,
  size: [6, 4, 6],
  lootContext,
  // Loose, so lifting a cable's far end can be checked.
  palette: { '.': 'air', '=': 'concrete', L: { furniture: 'electric_lamp' } },
  layers: [
    ['======', '======', '======', '======', '======', '======'],
    ['......', '......', '..L...', '......', '......', '......'],
    ['......', '......', '..L...', '......', '......', '......'],
    ['......', '......', '..L...', '......', '......', '......'],
  ],
});
const site = 'power_cable_look';
// Inputs for two floodlights and a wrench lie on the pad's open floor, so a build there joins the pad's grid.
const floor = { kind: 'pile', pos: [8, 43, 4] } as const;
const filler = { kind: 'pile', pos: [12, 43, 4] } as const;
const recipe = power.recipes.find((row) => row.id === 'build_floodlight')!;
const inputs = recipe.components.map((options) => {
  const { item, count } = options[0]!;
  return { id: `floodlight_${item}`, item, count: 2 * count, destination: floor };
});

export default {
  templates: [
    {
      id: 'power_cable_pad',
      size: [16, 5, 6],
      lootContext,
      palette: {
        '.': 'air',
        '=': 'concrete',
        T: { furniture: 'turbo_generator', fixed: true },
        L: { furniture: 'electric_lamp', fixed: true },
        // Loose, so the player can move it.
        R: { furniture: 'electric_lamp' },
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
          '................',
          '.TTTT......L.R..',
          '.TTTT...........',
          '................',
          '................',
          '................',
        ],
        [
          '................',
          '.TTTT......L.R..',
          '.TTTT...........',
          '................',
          '................',
          '................',
        ],
        [
          '................',
          '.TTTT......L.R..',
          '.TTTT...........',
          '................',
          '................',
          '................',
        ],
        [
          '................',
          '................',
          '................',
          '................',
          '................',
          '................',
        ],
      ],
    },
    shed('power_cable_shed'),
    shed('power_cable_far_shed'),
  ],
  layouts: [
    {
      id: site,
      bounds: { x0: -16, z0: -16, x1: 64, z1: 24 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      hordes: [],
      lootContext,
      buildings: [
        { template: 'power_cable_pad', position: [0, 21, 0], rotation: 0 },
        { template: 'power_cable_shed', position: [12, 21, 0], rotation: 0 },
        { template: 'power_cable_far_shed', position: [48, 21, 0], rotation: 0 },
      ],
      player: { position: [4, 21.5, -1], bearing: 180 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
        recipes: [...fixtureBase.recipes, recipe.id],
        kit: [
          ...fixtureBase.kit,
          { id: 'cable', item: 'power_cable', destination: { kind: 'hand', role: 'dominant' } },
          { id: 'wrench', item: 'wrench', destination: floor },
          // Enough to leave no room for the cable on the player: a plank in each hand, and a sheet in the hoodie's front
          // pocket, the only pocket the cable fits.
          { id: 'filler_plank_a', item: 'wooden_plank', destination: filler },
          { id: 'filler_plank_b', item: 'wooden_plank', destination: filler },
          { id: 'filler_sheet', item: 'sheet_steel_small', destination: filler },
          ...inputs,
        ],
      }),
    ),
  ],
};
