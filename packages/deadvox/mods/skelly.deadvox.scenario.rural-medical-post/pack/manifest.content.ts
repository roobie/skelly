import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.rural-medical-post',
  tier: 'scenario',
  content: ['starts'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.deadvox.rural-sites',
    'skelly.deadvox.site-generation',
    'skelly.light-sources',
    'skelly.medicine',
    'skelly.melee',
    'skelly.packaged-foods',
    'skelly.wearables',
  ],
});
