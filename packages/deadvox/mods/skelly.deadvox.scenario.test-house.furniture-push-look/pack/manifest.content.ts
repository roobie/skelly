import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.furniture-push-look',
  tier: 'scenario',
  optIn: true,
  content: ['furniture', 'layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
  ]),
});
