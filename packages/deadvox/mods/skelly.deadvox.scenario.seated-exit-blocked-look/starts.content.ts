import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const start = notSiteDefault(
  fixture({
    id: 'seatedexitblockedlook',
    site: 'seatedExitBlockedLook',
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    // Less ground to mesh and stream, so the look loads quickly.
    viewRadiusM: 64,
  }),
);

export default { starts: [start] };
