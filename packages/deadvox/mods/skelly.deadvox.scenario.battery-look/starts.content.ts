import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'batterylook',
        site: 'batteryLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the look loads quickly.
        viewRadiusM: 64,
        // The wrench on the player's back is in reach at every car, and both hands are free for the battery.
        kit: [
          ...fixtureBase.kit,
          { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' } },
          { id: 'wrench', item: 'wrench', destination: { kind: 'pocket', parent: 'pack', pocket: 0 } },
        ],
      }),
    ),
  ],
};
