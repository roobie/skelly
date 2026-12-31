import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// On the ground beside the player, so the hands stay free for a load.
const workTools = ['wrench', 'scissor_jack'].map(
  (item) => ({ id: item, item, destination: { kind: 'pile', pos: [1, 43, 0] } }) as const,
);

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'cargospaceslook',
        site: 'cargoSpacesLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [...fixtureBase.kit, ...workTools],
      }),
    ),
  ],
};
