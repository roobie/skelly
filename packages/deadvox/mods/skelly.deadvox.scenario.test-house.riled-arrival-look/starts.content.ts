import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'riledarrivallook',
        site: 'testHouseRiledArrivalLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      }),
    ),
  ],
};
