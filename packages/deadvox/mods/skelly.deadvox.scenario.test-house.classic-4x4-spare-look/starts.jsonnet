local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The classic 4×4's stowed spare by eye: the tester spawns at noon behind it, facing the wheel in its carrier.
{
  starts: [kit.fixture + {
    id: 'classicsparelook',
    site: 'testHouseClassic4x4SpareLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
