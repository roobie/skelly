local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The small finds look's start: in front of the row at noon, facing the finds.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'smallfindslook',
    site: 'smallFindsLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
