local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'drivespike',
    site: 'driveSpike',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    // Less ground to mesh and stream, so the spike loads quickly.
    viewRadiusM: 64,
  }],
}
