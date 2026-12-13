import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.calm-horde-relit-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'actors'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.actors',
    'skelly.manufactured-blocks',
    'skelly.materials',
    'skelly.structures',
  ]),
  overrides: [{ pack: 'skelly.deadvox.actors', entry: 'actors:shambler' }],
});
