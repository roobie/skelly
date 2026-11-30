local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'beamlook',
    site: 'testHouseBeamLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    supportLoss: [[3, 47, 29]],
    kit+: std.flattenArrays([
      [
        { id: 'beam_planks_' + stock.id, item: 'wooden_plank', count: 64, destination: { kind: 'pile', pos: stock.pos } },
        { id: 'beam_nails_' + stock.id, item: 'nails', count: 128, destination: { kind: 'pile', pos: stock.pos } },
        { id: 'beam_hammer_' + stock.id, item: 'hammer', destination: { kind: 'pile', pos: stock.pos } },
        { id: 'beam_saw_' + stock.id, item: 'hand_saw', destination: { kind: 'pile', pos: stock.pos } },
      ] for stock in [
        { id: 'start', pos: [-13, 43, 1] },
        { id: 'north_bank', pos: [-25, 43, 15] },
        { id: 'south_bank', pos: [-25, 43, 23] },
        { id: 'steel', pos: [-2, 42, 66] },
      ]
    ]),
  }],
}
