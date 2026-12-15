import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'vehiclefinishes',
      site: 'testHouseFinishes',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
