import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.medicine',
  tier: 'theme',
  content: ['medicine-items', 'models-medicine'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.materials', 'skelly.inventory'],
});
