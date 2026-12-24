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

// Driving is open so the seats are the game's own to drive; a debug run would otherwise hand a taken seat to the spike.
export default { starts: [{ ...start, driving: true }] };
