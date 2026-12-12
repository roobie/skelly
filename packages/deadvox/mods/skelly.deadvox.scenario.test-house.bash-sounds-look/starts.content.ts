import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'bashsoundslook',
      site: 'testHouseBashSoundsLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [...fixtureBase.kit, { id: 'hammer', item: 'hammer', destination: { kind: 'hand', role: 'dominant' } }],
    }),
  ],
};
