local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
// Its own pack because a start mod supplies exactly one start row. The graphics override carries the run's smaller
// view radius, so loading this start is all a driving test needs to do.
manifest(
  id='skelly.deadvox.scenario.drive-spike',
  tier='scenario',
  optIn=true,
  content=['graphics', 'layouts', 'starts', 'templates'],
  dependencies=kit.dependencies([
    'skelly.deadvox.actors', 'skelly.deadvox.site-generation', 'skelly.graphics', 'skelly.ground-vehicles',
    'skelly.manufactured-blocks', 'skelly.natural-world',
  ]),
  overrides=[
    { pack: 'skelly.graphics', entry: 'graphics:core' },
    { pack: 'skelly.deadvox.actors', entry: 'graphics:core' },
  ],
)
