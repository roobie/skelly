import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({ id: 'water_pursuit', site: 'water_pursuit', seed: 1, startTimeGameTimeOfDay: day.noonGameTimeOfDay }),
  ],
};
