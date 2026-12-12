import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.crisis-hq',
  tier: 'scenario',
  content: ['starts'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.deadvox.crisis-hq',
    'skelly.deadvox.site-generation',
    'skelly.light-sources',
    'skelly.medicine',
    'skelly.melee',
    'skelly.packaged-foods',
    'skelly.wearables',
  ],
});
