import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.melee',
  tier: 'theme',
  content: ['melee-items', 'models-melee'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: [
    'skelly.basic-recipes',
    'skelly.crafting',
    'skelly.hand-tools',
    'skelly.inventory',
    'skelly.materials',
    'skelly.melee-classes',
    'skelly.natural-world',
    'skelly.structures',
  ],
});
