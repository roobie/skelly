import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import { dependencies } from '../../../../../tools/content/lib/start-kit.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.weathering-test',
  tier: 'scenario',
  content: ['starts'],
  dependencies: dependencies(['skelly.deadvox.site-generation']),
});
