import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.explosives',
  tier: 'theme',
  content: ['explosives-items', 'explosives-sounds', 'models-explosives'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.inventory', 'skelly.melee-classes', 'skelly.natural-world'],
});
