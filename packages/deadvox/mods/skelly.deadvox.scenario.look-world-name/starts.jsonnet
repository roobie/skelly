local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'look_world_name',
    site: 'weatheringTest',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
