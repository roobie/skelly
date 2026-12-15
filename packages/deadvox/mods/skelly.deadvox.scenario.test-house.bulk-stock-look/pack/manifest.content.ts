import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.bulk-stock-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox',
    'skelly.basic-recipes',
    'skelly.deadvox.scenario.test-house',
    'skelly.materials',
    'skelly.structures',
  ]),
});
