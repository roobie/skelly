import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'holdoutrocklookbare',
      site: 'holdout_rock_look_bare',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
