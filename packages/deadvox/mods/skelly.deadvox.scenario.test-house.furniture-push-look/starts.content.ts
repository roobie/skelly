import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'furniturepushlook',
      site: 'testHouseFurniturePushLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
