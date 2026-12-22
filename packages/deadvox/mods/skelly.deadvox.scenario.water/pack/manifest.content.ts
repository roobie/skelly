import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.water',
  tier: 'scenario',
  content: ['layouts-water', 'starts'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.deadvox.actors',
    'skelly.deadvox.site-generation',
    'skelly.light-sources',
    'skelly.medicine',
    'skelly.melee',
    'skelly.packaged-foods',
    'skelly.wearables',
  ],
});
