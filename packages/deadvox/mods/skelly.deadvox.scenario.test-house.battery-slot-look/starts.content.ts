import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The battery slot on a light's item card by eye: a flashlight with a battery fitted and a spare battery,
// both in the jeans' pockets, so the card can be loaded and unloaded without any setup.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'batteryslotlook',
        site: 'testHouseAmalgam',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'flashlight', item: 'flashlight', destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
          { id: 'spare_battery', item: 'aa_battery', destination: { kind: 'pocket', parent: 'jeans', pocket: 1 } },
        ],
      }),
    ),
  ],
};
