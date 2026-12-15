import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.wearables',
  tier: 'theme',
  content: ['wearables-items', 'wearables-sounds', 'models-wearables'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.body', 'skelly.inventory', 'skelly.materials', 'skelly.melee-classes', 'skelly.readables'],
});
