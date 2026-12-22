import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'holdoutrocklookflank',
      site: 'holdout_rock_look_flank',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
