import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import towersLook from '../skelly.deadvox.scenario.holdout.towers-look/towers.content.ts';
import wavesLook from '../skelly.deadvox.scenario.holdout.waves-look/starts.content.ts';

const tower = towersLook.templates[0]!;
const { asks: _pad, start: _padStart, ...mixedWaves } = wavesLook.scenarios[0]!;
const site = 'holdout_tower_encounter';
// Edge anchors spawn a wave at the bounds, so the margin sets how far off the first enemies appear.
const reachMetres = 40;

export default {
  templates: [tower],
  scenarios: [
    {
      ...mixedWaves,
      id: site,
      bounds: { x0: -reachMetres, z0: -reachMetres, x1: reachMetres, z1: reachMetres },
      start: { ask: 'tower' },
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
          ...fixtureBase.kit,
          { id: 'shotgun', item: 'pump_shotgun', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
          {
            id: 'buckshot',
            item: 'shell_12_gauge_00_buck',
            count: 40,
            destination: { kind: 'pocket', parent: 'jeans', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
