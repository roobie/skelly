import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Not debug-only: the car is driven dry and refilled as a player does it, with debug off.
const { debugOnly: _, ...start } = notSiteDefault(
  fixture({
    id: 'lastdropslook',
    site: 'lastDropsLook',
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    viewRadiusM: 64,
    // The can stays where the drive began, to be walked back to.
    kit: [
      ...fixtureBase.kit,
      { id: 'last_drops_can', item: 'jerry_can', destination: { kind: 'pile', pos: [-6, 42, -5] } },
    ],
  }),
);

export default { starts: [start] };
