import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.basic-recipes',
  tier: 'theme',
  content: [
    'basic-recipes-items',
    'basic-recipes-furniture',
    'basic-recipes-construction',
    'workshop-family',
    'fire-drill',
    'charcoal',
  ],
  dependencies: [
    'skelly.building-blocks',
    'skelly.containers',
    'skelly.crafting',
    'skelly.flame-tools',
    'skelly.hand-tools',
    'skelly.inventory',
    'skelly.manufactured-blocks',
    'skelly.materials',
    'skelly.medicine',
    'skelly.natural-world',
    'skelly.readables',
    'skelly.structures',
    'skelly.wearables',
  ],
});
