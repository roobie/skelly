import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.gauntlet.render-scale-look',
  tier: 'scenario',
  optIn: true,
  content: ['starts', 'graphics'],
  dependencies: dependencies(['skelly.deadvox.actors', 'skelly.deadvox.scenario.gauntlet.debug', 'skelly.graphics']),
  overrides: [
    { entry: 'graphics:core', pack: 'skelly.graphics' },
    { entry: 'graphics:core', pack: 'skelly.deadvox.actors' },
  ],
});
