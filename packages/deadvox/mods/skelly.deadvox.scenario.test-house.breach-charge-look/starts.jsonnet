local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'breachchargelook',
    site: 'testHouseBreachChargeLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'charge', item: 'breach_charge', destination: { kind: 'hand', role: 'dominant' } },
      { id: 'charge_bag', item: 'hiking_backpack', destination: { kind: 'worn' } },
      { id: 'sledge', item: 'sledgehammer', destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 } },
    ] + [
      { id: 'spare_charge_' + i, item: 'breach_charge', destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 } }
      for i in std.range(1, 2)
    ] + [
      { id: 'quick_charge_' + i, item: 'breach_charge_quick_look', destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 } }
      for i in std.range(1, 4)
    ] + [
      { id: 'save_charge_' + i, item: 'breach_charge_save_look', destination: { kind: 'pocket', parent: 'charge_bag', pocket: 0 } }
      for i in std.range(1, 2)
    ] + [
      { id: 'blocked_stock_' + i, item: 'breach_charge', destination: { kind: 'pile', pos: [-13, 43, 31] } }
      for i in std.range(1, 18)
    ],
  }],
}
