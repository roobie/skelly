local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'calmhordelampslook', site: 'testHouseCalmHordeLampsLook',
    startTimeGameTimeOfDay: kit.day.midnightGameTimeOfDay,
    kit: kit.fixture.kit + [
      { id: 'near_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-41, 42, 64] } },
      { id: 'far_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-51, 42, 64] } },
      { id: 'fenced_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-56, 42, 55] } },
    ],
  }],
}
