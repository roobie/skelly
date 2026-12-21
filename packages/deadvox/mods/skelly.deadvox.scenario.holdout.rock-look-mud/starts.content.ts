import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'holdoutrocklookmud',
      site: 'holdout_rock_look_mud',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
