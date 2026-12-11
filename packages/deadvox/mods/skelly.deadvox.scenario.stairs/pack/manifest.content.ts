import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.scenario.stairs',
  tier: 'scenario',
  content: ['layouts-stairs', 'starts', 'templates-stairs'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.building-blocks',
    'skelly.deadvox.actors',
    'skelly.deadvox.site-generation',
    'skelly.firearms',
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
