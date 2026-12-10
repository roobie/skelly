local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The handbrake look's start: at noon beside the hatchback on the hill's crown.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'handbrakehilllook',
    site: 'handbrakeHillLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    // Less ground to mesh and stream, so the look loads quickly.
    viewRadiusM: 64,
  }],
}
