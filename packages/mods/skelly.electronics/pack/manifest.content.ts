import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.electronics',
  tier: 'theme',
  content: ['electronics-items', 'models-electronics'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: [
    'skelly.crafting',
    'skelly.hand-tools',
    'skelly.inventory',
    'skelly.light-sources',
    'skelly.materials',
    'skelly.natural-world',
    'skelly.structures',
  ],
});
