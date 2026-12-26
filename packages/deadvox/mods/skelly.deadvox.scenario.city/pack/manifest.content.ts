import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.city',
  tier: 'scenario',
  content: ['starts'],
  dependencies: ['skelly.deadvox.site-generation', 'skelly.medicine', 'skelly.packaged-foods', 'skelly.wearables'],
});
