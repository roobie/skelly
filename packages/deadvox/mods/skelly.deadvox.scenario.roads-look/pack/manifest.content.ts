import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.roads-look',
  tier: 'scenario',
  optIn: true,
  content: ['roads-look'],
  dependencies: dependencies(['skelly.deadvox.roads', 'skelly.deadvox.site-generation', 'skelly.body']),
});
