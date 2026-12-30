import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'enginenoiselook',
        site: 'engineNoiseLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        viewRadiusM: 128,
      }),
    ),
  ],
};
