import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.test-house.debug-attributes-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts'],
  dependencies: dependencies([
    'skelly.building-blocks',
    'skelly.deadvox.buildings',
    'skelly.deadvox.scenario.test-house',
  ]),
});
