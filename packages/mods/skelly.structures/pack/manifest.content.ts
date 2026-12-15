import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.structures',
  tier: 'theme',
  content: [
    'structures-furniture',
    'structures-fixtures',
    'structures-items',
    'structures-sounds',
    'models-structures',
    'windows',
  ],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.inventory', 'skelly.materials', 'skelly.natural-world'],
});
