import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'falldroplook',
      site: 'testHouseFallDropLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      supportLoss: [[-8, 48, 30]],
    }),
  ],
};
