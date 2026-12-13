import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'classicsparelook',
      site: 'testHouseClassic4x4SpareLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
