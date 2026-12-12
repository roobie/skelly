import { fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'lampviewlook',
      site: 'testHouseLampView',
      startTimeGameTimeOfDay: '22:00',
      kit: [
        ...fixtureBase.kit,
        { id: 'glass_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [3, 42, -38] } },
        { id: 'hidden_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [12, 42, -38] } },
        { id: 'spill_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [24, 44, -39] } },
      ],
    }),
  ],
};
