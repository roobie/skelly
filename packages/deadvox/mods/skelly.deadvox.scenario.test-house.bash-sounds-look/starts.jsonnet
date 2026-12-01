local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'bashsoundslook',
    site: 'testHouseBashSoundsLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit: kit.fixture.kit + [{ id: 'hammer', item: 'hammer', destination: { kind: 'hand', role: 'dominant' } }],
  }],
}
