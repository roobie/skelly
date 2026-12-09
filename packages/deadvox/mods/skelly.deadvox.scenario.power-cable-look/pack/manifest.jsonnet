local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The look runs the thermal plant's module from the start, so it replaces that module's blueprint with the hum look's,
// which has no seeded failure.
manifest(
  id='skelly.deadvox.scenario.power-cable-look', tier='scenario', optIn=true,
  content=['running-plant', 'starts'],
  dependencies=kit.dependencies([
    'skelly.electric-power', 'skelly.electronics', 'skelly.household-electrical', 'skelly.building-blocks',
    'skelly.materials',
  ]),
  overrides=[{ pack: 'skelly.electric-power', entry: 'partBlueprints:turbo_generator' }],
)
