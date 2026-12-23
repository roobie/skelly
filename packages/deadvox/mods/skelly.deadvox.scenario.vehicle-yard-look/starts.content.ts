import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// On the ground between the saloon and the hatchback, by their front wheels, so it is in reach of the work and the
// hands stay free for a wheel.
const wheelTools = ['wrench', 'scissor_jack'].map(
  (item) => ({ id: item, item, destination: { kind: 'pile', pos: [14, 42, -21] } }) as const,
);

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'vehicleyardlook',
        site: 'vehicleYardLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [...fixtureBase.kit, ...wheelTools],
      }),
    ),
  ],
};
