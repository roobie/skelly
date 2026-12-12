import { fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'itemlightlook',
      site: 'testHouseItemLightLook',
      startTimeGameTimeOfDay: '22:00',
      kit: [
        ...fixtureBase.kit,
        {
          id: 'lantern',
          item: 'oil_lamp',
          lit: true,
          destination: { kind: 'hand', role: 'dominant' },
        },
      ],
    }),
  ],
};
