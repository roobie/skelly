import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.lamp-crowd-look',
  tier: 'scenario',
  optIn: true,
  content: ['enemies', 'templates', 'layouts', 'starts'],
  dependencies: dependencies([
    'skelly.building-blocks',
    'skelly.deadvox.actors',
    'skelly.deadvox.scenario.test-house',
    'skelly.deadvox.labs.underground',
  ]),
});
