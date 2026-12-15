import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import towersLook from '../skelly.deadvox.scenario.holdout.towers-look/towers.content.ts';
import wavesLook from '../skelly.deadvox.scenario.holdout.waves-look/starts.content.ts';

const tower = towersLook.templates[0]!;
const { asks: _pad, start: _padStart, ...mixedWaves } = wavesLook.scenarios[0]!;
const site = 'holdout_tower_encounter';
// Edge anchors spawn a wave at the bounds, so this half-width sets how far off the first enemies appear.
const reachMetres = 40;
const bounds = { x0: -reachMetres, z0: -reachMetres, x1: reachMetres, z1: reachMetres };
const { kit } = wavesLook.starts[0]!;

export default {
  templates: [tower],
  scenarios: [
    {
      ...mixedWaves,
      id: site,
      bounds,
      // Open ground still draws lone trees; a treeless region over the whole land keeps sight lines and height fair.
      woodlands: [
        {
          polygon: [
            [bounds.x0, bounds.z0],
            [bounds.x1, bounds.z0],
            [bounds.x1, bounds.z1],
            [bounds.x0, bounds.z1],
          ],
          profile: 'treeless',
        },
      ],
      waves: { ...mixedWaves.waves, horizonGameHours: 3 },
      start: { ask: 'tower', stand: 'inside' },
      asks: [{ kind: 'place', id: 'tower', template: tower.id, at: [0, 0] }],
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...kit,
          {
            id: 'buckshot_reserve',
            item: 'shell_12_gauge_00_buck',
            count: 40,
            destination: { kind: 'pocket', parent: 'jeans', pocket: 1 },
          },
        ],
      }),
    ),
  ],
};
