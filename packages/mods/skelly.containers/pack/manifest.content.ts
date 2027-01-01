import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.containers',
  tier: 'theme',
  content: ['containers-items', 'clay-jar', 'models-containers'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/fuel-parts.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.body', 'skelly.fuel', 'skelly.inventory', 'skelly.natural-world', 'skelly.wearables'],
});
