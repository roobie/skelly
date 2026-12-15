import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.hand-tools',
  tier: 'theme',
  content: ['hand-tools-items', 'models-hand-tools'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.household', 'skelly.inventory', 'skelly.materials', 'skelly.melee-classes'],
});
