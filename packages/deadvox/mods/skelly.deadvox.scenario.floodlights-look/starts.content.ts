import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const context = { usage: ['Residential'], tier: 'Tier1' };
// The two floodlights are the same piece. The western one shares a grid with a generator shed, so it is powered; the
// eastern one is its own grid, with no source. A running generator hums, and a group hears it, so the shed stands
// beyond the group's hearing: only the light draws it. The start runs the generator, since a found one starts off.
const floodlight = { furniture: 'floodlight', facing: 's', fixed: true };
const floor = ['==', '=='];
export default {
  templates: [
    {
      id: 'floodlights_look_floodlight',
      size: [2, 5, 2],
      lootContext: context,
      palette: { '=': 'concrete', F: floodlight },
      layers: [floor, ...Array.from({ length: 4 }, () => ['FF', 'FF'])],
    },
    {
      id: 'floodlights_look_generator',
      size: [2, 3, 2],
      lootContext: context,
      palette: { '=': 'concrete', G: { furniture: 'fuel_generator', fixed: true } },
      layers: [floor, ['GG', 'GG'], ['GG', 'GG']],
    },
  ],
  layouts: [
    {
      id: 'floodlights_look',
      bounds: { x0: -32, z0: -56, x1: 32, z1: 72 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      lootContext: context,
      buildings: [
        {
          template: 'floodlights_look_floodlight',
          grid: 'floodlights_look_powered',
          position: [-10, 21, 0],
          rotation: 0,
        },
        { template: 'floodlights_look_floodlight', position: [8, 21, 0], rotation: 0 },
        // Beyond the far reach of the generator's hum from the group; see
        // `packages/mods/skelly.electric-power/power.jsonnet`, `fuel_generator`.
        {
          template: 'floodlights_look_generator',
          grid: 'floodlights_look_powered',
          position: [-10, 21, -50],
          rotation: 0,
        },
      ],
      // As far from both floodlights, beyond where a household lamp is seen and well within a floodlight's reach.
      hordes: [{ id: 'floodlights_look_group', position: [-0.5, 21.5, 50], members: [6, 6] }],
      player: { position: [16, 21.5, -8], bearing: 195 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: 'floodlights_look',
        site: 'floodlights_look',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
        switches: [{ furniture: 'fuel_generator', at: [-20, 43, -100], enabled: true }],
      }),
    ),
  ],
};
