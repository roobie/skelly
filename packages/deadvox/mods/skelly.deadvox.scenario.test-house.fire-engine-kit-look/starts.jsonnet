local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The fire engine's stowed kit by eye: the tester spawns at noon facing its open near mid locker.
{
  starts: [kit.fixture + {
    id: 'fireenginekitlook',
    site: 'testHouseFireEngineKitLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
