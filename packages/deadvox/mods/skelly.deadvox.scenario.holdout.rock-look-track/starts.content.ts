import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'holdoutrocklooktrack',
      site: 'holdout_rock_look_track',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
