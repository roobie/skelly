import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Not debug-only: the drive is judged as a player drives it, with debug off.
const { debugOnly: _, ...start } = notSiteDefault(
  fixture({
    id: 'vehicledrivelook',
    site: 'vehicleDriveLook',
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    viewRadiusM: 64,
    kit: fixtureBase.kit,
  }),
);

export default { starts: [{ ...start, driving: true }] };
