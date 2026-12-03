local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  id: 'skelly.deadvox.scenario.test-house.exertion-worn-look',
  version: '1', tier: 'scenario', product: false, optIn: true,
  dependencies: kit.dependencies(['skelly.deadvox.scenario.test-house', 'skelly.firearms', 'skelly.body']),
  files: [{ kind: 'content', path: 'content.json' }],
  overrides: [{ entry: 'body:player', pack: 'skelly.body' }, { entry: 'pools:stamina', pack: 'skelly.body' }],
}
