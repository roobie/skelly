import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'enginenoiseopenlook',
        site: 'engineNoiseOpenLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        viewRadiusM: 128,
      }),
    ),
  ],
};
