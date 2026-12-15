import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'controlslook',
        site: 'testHouse',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      }),
    ),
  ],
};
