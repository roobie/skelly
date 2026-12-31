import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'enginenoisetrucklook',
        site: 'engineNoiseTruckLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        viewRadiusM: 128,
      }),
    ),
  ],
};
