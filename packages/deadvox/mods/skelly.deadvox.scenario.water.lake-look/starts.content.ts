import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({ id: 'water_lake', site: 'lake_demo', seed: 1, startTimeGameTimeOfDay: day.noonGameTimeOfDay }),
    ),
  ],
};
