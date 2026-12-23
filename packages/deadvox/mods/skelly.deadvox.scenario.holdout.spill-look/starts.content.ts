import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'spilllook',
        site: 'spillLook',
        seed: 1,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'lamp', item: 'headlamp', destination: { kind: 'worn' } },
          { id: 'boots', item: 'rubber_boots', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
        ],
      }),
    ),
  ],
};
