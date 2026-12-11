import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.basic-foods',
  tier: 'theme',
  content: ['basic-foods-items', 'models-basic-foods'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.inventory'],
});
