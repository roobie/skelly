import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.crisis-hq',
  tier: 'product',
  content: ['crisis-hq-fixtures', 'crisis-hq'],
  dependencies: [
    'skelly.building-blocks',
    'skelly.deadvox.actors',
    'skelly.deadvox.camp',
    'skelly.deadvox.loot',
    'skelly.deadvox.rural-sites',
    'skelly.deadvox.site-generation',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.structures',
  ],
});
