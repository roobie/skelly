import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Not debug-only: the check is that refuelling works in normal play.
const { debugOnly: _, ...start } = notSiteDefault(
  fixture({
    id: 'vehiclefuellook',
    site: 'vehicleFuelLook',
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    viewRadiusM: 64,
    kit: [
      ...fixtureBase.kit,
      { id: 'petrol', item: 'jerry_can', destination: { kind: 'hand', role: 'dominant' } },
      { id: 'diesel', item: 'diesel_can', destination: { kind: 'hand', role: 'off' } },
    ],
  }),
);

export default { starts: [start] };
