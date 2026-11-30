local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'beamlook',
    site: 'testHouseBeamLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    supportLoss: [[3, 47, 29]],
    kit+: [
      { id: 'beam_planks', item: 'wooden_plank', count: 12, destination: { kind: 'pile', pos: [-2, 42, 66] } },
      { id: 'beam_nails', item: 'nails', count: 24, destination: { kind: 'pile', pos: [-2, 42, 66] } },
      { id: 'beam_hammer', item: 'hammer', destination: { kind: 'pile', pos: [-2, 42, 66] } },
      { id: 'beam_saw', item: 'hand_saw', destination: { kind: 'pile', pos: [-2, 42, 66] } },
    ],
  }],
}
