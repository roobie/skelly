import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'severedlook',
      site: 'testHouseSeveredLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
