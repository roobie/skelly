import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Not debug-only: the car is driven dry and refilled as a player does it, with debug off.
const { debugOnly: _, ...start } = notSiteDefault(
  fixture({
    id: 'lastdropslook',
    site: 'lastDropsLook',
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    viewRadiusM: 64,
    // The car's own can draws its level from the seed, so the seed is fixed.
    seed: 1,
  }),
);

export default { starts: [start] };
