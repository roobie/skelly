local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'worksiteslook',
    site: 'workSitesLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
