import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'holdoutsurfacelook',
      site: 'holdout_surface_look',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
