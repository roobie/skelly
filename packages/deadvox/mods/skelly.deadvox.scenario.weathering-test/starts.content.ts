import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [fixture({ id: 'weatheringtest', site: 'weatheringTest', startTimeGameTimeOfDay: day.noonGameTimeOfDay })],
};
