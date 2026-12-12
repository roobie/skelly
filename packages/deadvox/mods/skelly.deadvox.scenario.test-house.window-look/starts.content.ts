import { fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'windowlook',
        site: 'testHouseWindowLook',
        startTimeGameTimeOfDay: '22:00',
        kit: [
          ...fixtureBase.kit,
          { id: 'hammer', item: 'hammer', destination: { kind: 'hand', role: 'dominant' } },
          { id: 'lamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'off' } },
        ],
      }),
    ),
  ],
};
