import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'vergespilllook',
        site: 'vergeSpillLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the roads load quickly.
        viewRadiusM: 64,
      }),
    ),
  ],
};
