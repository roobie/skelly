import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.tutorial',
  tier: 'scenario',
  content: ['starts', 'tutorial'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.building-blocks',
    'skelly.deadvox.actors',
    'skelly.deadvox.site-generation',
    'skelly.electric-power',
    'skelly.firearms',
    'skelly.hand-tools',
    'skelly.light-sources',
    'skelly.manufactured-blocks',
    'skelly.medicine',
    'skelly.melee',
    'skelly.natural-world',
    'skelly.packaged-foods',
    'skelly.structures',
    'skelly.wearables',
  ],
});
