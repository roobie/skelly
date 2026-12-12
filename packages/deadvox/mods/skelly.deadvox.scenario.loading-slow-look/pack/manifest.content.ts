import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.loading-slow-look',
  tier: 'scenario',
  optIn: true,
  dependencies: dependencies(['skelly.deadvox.scenario.test-house.debug', 'skelly.deadvox.actors', 'skelly.graphics']),
  content: ['content'],
  overrides: [
    { entry: 'graphics:core', pack: 'skelly.graphics' },
    { entry: 'graphics:core', pack: 'skelly.deadvox.actors' },
  ],
});
