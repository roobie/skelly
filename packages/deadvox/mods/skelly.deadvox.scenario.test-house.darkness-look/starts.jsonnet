local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// Night, so the lamps are the light; the start switches on the shed generator that supplies them.
{
  starts: [kit.fixture + {
    id: 'darknesslook',
    site: 'testHouseDarknessLook',
    startTimeGameTimeOfDay: '22:00',
    switchedOn: [import '../skelly.deadvox.scenario.test-house/shed-generator.libsonnet'],
  }],
}
