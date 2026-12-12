import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.furniture-shove-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.actors',
    'skelly.deadvox.camp',
    'skelly.containers',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.structures',
  ]),
});
