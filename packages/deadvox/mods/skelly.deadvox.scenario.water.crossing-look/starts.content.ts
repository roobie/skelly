import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({ id: 'water_crossing', site: 'water_crossing', seed: 1, startTimeGameTimeOfDay: day.noonGameTimeOfDay }),
  ],
};
