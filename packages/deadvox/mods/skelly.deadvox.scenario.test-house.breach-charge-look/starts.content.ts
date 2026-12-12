import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'breachchargelook',
      site: 'testHouseBreachChargeLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'charge', item: 'breach_charge', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'charge_bag', item: 'hiking_backpack', destination: { kind: 'worn' } },
        { id: 'sledge', item: 'sledgehammer', destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 } },
        {
          id: 'spare_charges',
          item: 'breach_charge',
          count: 2,
          destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 },
        },
        {
          id: 'quick_charges',
          item: 'breach_charge_quick_look',
          count: 4,
          destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 },
        },
        {
          id: 'save_charges',
          item: 'breach_charge_save_look',
          count: 2,
          destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 },
        },
        { id: 'blocked_stock', item: 'breach_charge', count: 18, destination: { kind: 'pile', pos: [-13, 43, 31] } },
      ],
    }),
  ],
};
