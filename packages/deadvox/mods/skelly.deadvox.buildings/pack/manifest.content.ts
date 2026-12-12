import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import assets from '../assets/manifest.json' with { type: 'json' };

export default packManifest({
  id: 'skelly.deadvox.buildings',
  tier: 'product',
  content: [
    'aftermath-tags',
    'building-briefs',
    'buildings-sounds',
    'furniture-hunting',
    'furniture-workshop',
    'furniture',
    'map-kits',
    'outbuildings',
    'rural-damaged',
    'rural-house',
    'rural-plot',
    'templates-workshop',
    'templates',
    'village-shop',
    'works-stores',
    'world-settings',
  ],
  assets,
  json: ['assets/manifest.json'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.body',
    'skelly.building-blocks',
    'skelly.deadvox.actors',
    'skelly.deadvox.loot',
    'skelly.household-electrical',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.structures',
  ],
});
