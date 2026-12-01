local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'furnitureshovelook',
    site: 'testHouseFurnitureShoveLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'backpack', item: 'hiking_backpack', condition: 1, destination: { kind: 'worn' } },
      { id: 'spare_sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'pocket', parent: 'backpack', pocket: 0 } },
      { id: 'spare_bandages', item: 'bandage', count: 4, destination: { kind: 'pocket', parent: 'backpack', pocket: 1 } },
    ],
  }],
}
