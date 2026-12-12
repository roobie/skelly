import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'rampslook',
        site: 'rampsLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the features load quickly.
        viewRadiusM: 64,
        kit: [
          ...fixtureBase.kit,
          // A heavy blow digs soil, so a dug hole shows beside the natural ones; the grenades blast craters into slopes.
          { id: 'sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
          {
            id: 'frag_grenade',
            item: 'frag_grenade',
            count: 4,
            destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
