import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';
import magazine from '../../../skelly-assets/built/skelly.firearms/gungen/magazine_stanag_30.model.json' with {
  type: 'json',
};

// Noon beside the holding pen's rail with a rifle in hand, a full magazine fitted and rounds pocketed for refills, so
// the check is a shot over the rail.
export default {
  starts: [
    fixture({
      id: 'holdoutholdingpenlook',
      site: 'holdoutHoldingPenLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'rifle', item: 'rifle_assault', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
        {
          id: 'magazine',
          item: 'magazine_stanag_30',
          cartridges: Array.from({ length: magazine.gun.capacity }, () => 'cartridge_5_d_56x45'),
          destination: { kind: 'slot', parent: 'rifle', slot: 'magazine' },
        },
        {
          id: 'rounds',
          item: 'cartridge_5_d_56x45',
          count: 60,
          destination: { kind: 'pocket', parent: 'jeans', pocket: 1 },
        },
      ],
    }),
  ],
};
