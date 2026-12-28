import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'prismslook',
        site: 'prismsLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        viewRadiusM: 64,
        startSeat: 'prismsLook.tracked',
      }),
    ),
  ],
};
