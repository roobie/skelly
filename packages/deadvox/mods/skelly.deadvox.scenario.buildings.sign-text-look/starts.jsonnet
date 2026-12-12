local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'signtextlook',
    site: 'signTextLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
