import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The showroom deck keeps furniture and held-menu checks together.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'actionmenulook',
        site: 'testHouse',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          {
            id: 'machete',
            item: 'machete',
            condition: 0.6,
            destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 },
          },
          { id: 'whetstone', item: 'whetstone', destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } },
          { id: 'rag', item: 'rag', count: 2, destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
          { id: 'flashlight', item: 'flashlight', destination: { kind: 'hand', role: 'dominant' } },
          { id: 'battery', item: 'aa_battery', destination: { kind: 'hand', role: 'off' } },
        ],
        wounds: [
          { region: 'leftArm', bleeding: 'moderate' },
          { region: 'rightArm', bleeding: 'moderate' },
        ],
      }),
    ),
  ],
};
