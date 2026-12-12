import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'supportburiedlook',
      site: 'testHouseSupportBuriedLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      supportLoss: [[-22, 48, 30]],
    }),
  ],
};
