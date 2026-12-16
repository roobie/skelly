import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.exertion-worn-look',
  tier: 'scenario',
  optIn: true,
  dependencies: dependencies(['skelly.deadvox.scenario.test-house', 'skelly.firearms', 'skelly.body']),
  content: ['content'],
  overrides: [
    { entry: 'body:player', pack: 'skelly.body' },
    { entry: 'pools:stamina', pack: 'skelly.body' },
  ],
});
