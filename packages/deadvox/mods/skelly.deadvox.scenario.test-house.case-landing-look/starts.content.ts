import magazineModel from '../../../../packages/skelly-assets/built/skelly.firearms/gungen/magazine_pistol_9.model.json' with {
  type: 'json',
};
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

const magazine = magazineModel.gun;

// Case landings by ear: the pistol in hand with a full magazine fitted, so one rack chambers a round, and a box's
// worth of rounds pocketed for refills.
export default {
  starts: [
    fixture({
      id: 'caselandinglook',
      site: 'testHouseCaseLandingLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'pistol', item: 'pistol_service', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
        {
          id: 'magazine',
          item: 'magazine_pistol_9',
          cartridges: Array.from({ length: magazine.capacity }, () => 'cartridge_9x19'),
          destination: { kind: 'slot', parent: 'pistol', slot: 'magazine' },
        },
        {
          id: 'rounds',
          item: 'cartridge_9x19',
          count: 50,
          destination: { kind: 'pocket', parent: 'jeans', pocket: 1 },
        },
      ],
    }),
  ],
};
