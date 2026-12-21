import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'holdoutrocklookcrest',
      site: 'holdout_rock_look_crest',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
