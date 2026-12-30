import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Not debug-only: the locks are judged as a player uses them, with debug off.
const { debugOnly: _, ...start } = notSiteDefault(
  fixture({
    id: 'vehiclelockslook',
    site: 'vehicleLocksLook',
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    viewRadiusM: 64,
    kit: fixtureBase.kit,
  }),
);

export default { starts: [start] };
