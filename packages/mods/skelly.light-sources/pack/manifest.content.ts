import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.light-sources',
  tier: 'theme',
  content: ['light-sources-items', 'models-light-sources'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: [
    'skelly.crafting',
    'skelly.fuel',
    'skelly.hand-tools',
    'skelly.inventory',
    'skelly.materials',
    'skelly.natural-world',
  ],
});
