local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  id: 'skelly.deadvox.scenario.test-house.waiting-practice-look',
  version: '1', tier: 'scenario', product: false, optIn: true,
  dependencies: kit.dependencies(['skelly.deadvox.scenario.test-house', 'skelly.body', 'skelly.progression', 'skelly.electronics']),
  files: [{ kind: 'content', path: 'content.json' }],
  overrides: [{ entry: 'body:player', pack: 'skelly.body' }, { entry: 'skillProgression:core', pack: 'skelly.progression' }],
}
