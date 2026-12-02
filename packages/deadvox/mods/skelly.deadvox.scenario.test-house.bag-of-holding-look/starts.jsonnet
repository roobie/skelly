local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The loose material starts beside the player, while the mixed kit shows the worn stockpile already in use.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'bagofholdinglook',
    site: 'testHouse',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'loose_planks_' + i, item: 'wooden_plank', count: 6, destination: { kind: 'pile', pos: [-17 + i % 5, 43, -1 + std.floor(i / 5)] } }
      for i in std.range(0, 9)
    ] + [
      { id: 'bag_planks', item: 'wooden_plank', count: 12, destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } },
      { id: 'bag_nails', item: 'nails', count: 12, destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } },
      { id: 'bag_scrap', item: 'scrap_metal', count: 6, destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } },
      { id: 'bag_shotgun', item: 'pump_shotgun', destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } },
    ],
  }],
}
