import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// On the player's back the tools are in reach at every wheel, down the hill and on a roof, and both hands are free.
const inPack = { kind: 'pocket', parent: 'pack', pocket: 0 } as const;

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'bellylook',
        site: 'bellyLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the look loads quickly.
        viewRadiusM: 64,
        kit: [
          ...fixtureBase.kit,
          { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' } },
          { id: 'wrench', item: 'wrench', destination: inPack },
          { id: 'jack', item: 'scissor_jack', destination: inPack },
        ],
      }),
    ),
  ],
};
