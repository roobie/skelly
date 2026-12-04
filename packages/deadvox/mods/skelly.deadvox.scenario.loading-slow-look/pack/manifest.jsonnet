local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  id: 'skelly.deadvox.scenario.loading-slow-look',
  version: '1', tier: 'scenario', product: false, optIn: true,
  dependencies: kit.dependencies(['skelly.deadvox.scenario.test-house.debug', 'skelly.deadvox.actors', 'skelly.graphics']),
  files: [{ kind: 'content', path: 'content.json' }],
  overrides: [
    { entry: 'graphics:core', pack: 'skelly.graphics' },
    { entry: 'graphics:core', pack: 'skelly.deadvox.actors' },
  ],
}
