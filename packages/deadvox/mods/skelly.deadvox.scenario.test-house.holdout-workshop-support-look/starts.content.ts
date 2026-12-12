import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'holdoutworkshopsupportlook',
        site: 'testHouseHoldoutWorkshopSupportLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        supportLoss: [[69, 47, 57]],
      }),
    ),
  ],
};
