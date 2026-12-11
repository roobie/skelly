import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.enemy-hits-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.actors',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.senses',
    'skelly.structures',
  ]),
});
