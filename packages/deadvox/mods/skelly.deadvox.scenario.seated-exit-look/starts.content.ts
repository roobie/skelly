import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'seatedexitlook',
        site: 'seatedExitLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the look loads quickly.
        viewRadiusM: 64,
      }),
    ),
  ],
};
