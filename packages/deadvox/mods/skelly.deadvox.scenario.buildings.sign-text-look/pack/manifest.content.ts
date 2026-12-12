import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.buildings.sign-text-look',
  tier: 'scenario',
  optIn: true,
  content: ['layouts', 'starts', 'templates'],
  dependencies: dependencies([
    'skelly.deadvox.buildings',
    'skelly.deadvox.rural-sites',
    'skelly.deadvox.work-sites',
    'skelly.manufactured-blocks',
  ]),
});
