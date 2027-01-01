import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.felling-look',
  tier: 'scenario',
  optIn: true,
  debugOnly: true,
  content: ['layouts', 'site-generation', 'starts'],
  dependencies: dependencies([
    'skelly.deadvox.scenario.test-house.debug',
    'skelly.deadvox.site-generation',
    'skelly.natural-world',
    'skelly.wearables',
  ]),
  overrides: [{ pack: 'skelly.deadvox.site-generation', entry: 'siteGeneration:authored' }],
});
