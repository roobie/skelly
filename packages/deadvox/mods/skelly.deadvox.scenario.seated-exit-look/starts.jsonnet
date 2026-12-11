local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The seated exit look's start, at noon; where the player stands is the site's (`layouts.content.ts`).
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'seatedexitlook',
    site: 'seatedExitLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    // Less ground to mesh and stream, so the look loads quickly.
    viewRadiusM: 64,
  }],
}
