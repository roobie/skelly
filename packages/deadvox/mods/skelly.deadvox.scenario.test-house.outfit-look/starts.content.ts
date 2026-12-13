import shotgunModel from '../../../../packages/skelly-assets/built/skelly.firearms/gungen/shotgun_pump.model.json' with {
  type: 'json',
};
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

const shotgun = shotgunModel.gun;

const buckshot = 'shell_12_gauge_00_buck';

// The tester kills the neighbours to search their bodies, so the shotgun starts loaded with shells to spare.
export default {
  starts: [
    fixture({
      id: 'outfitlook',
      site: 'testHouseOutfitLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        {
          id: 'shotgun',
          item: 'pump_shotgun',
          condition: 1,
          tube: Array.from({ length: shotgun.internalMagazine.capacity }, () => buckshot),
          destination: { kind: 'hand', role: 'dominant' },
        },
        { id: 'buckshot', item: buckshot, count: 24, destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
      ],
    }),
  ],
};
