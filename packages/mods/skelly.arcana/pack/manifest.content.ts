import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.arcana',
  tier: 'theme',
  content: ['models-arcana'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.natural-world'],
});
