import { fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'lampcubeone',
      site: 'testHouseLampCube',
      startTimeGameTimeOfDay: '22:00',
      kit: [
        ...fixtureBase.kit,
        {
          id: 'lamp',
          item: 'oil_lamp',
          lit: true,
          destination: { kind: 'hand', role: 'dominant' },
        },
      ],
    }),
  ],
} as const;
