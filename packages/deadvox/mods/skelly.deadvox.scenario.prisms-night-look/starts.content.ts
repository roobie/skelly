import { fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'prismsnightlook',
        site: 'prismsLook',
        startTimeGameTimeOfDay: '22:00',
        viewRadiusM: 64,
        startSeat: 'prismsLook.tracked',
      }),
    ),
  ],
};
