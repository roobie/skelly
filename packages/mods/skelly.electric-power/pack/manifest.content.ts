import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.electric-power',
  tier: 'theme',
  content: [
    'electric-power-items',
    'electric-power-furniture',
    'electric-power-sounds',
    'power',
    'siren',
    'fence',
    'turret',
    'remote-switching',
    'thermal-plant',
    'models-electric-power',
  ],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: [
    'skelly.body',
    'skelly.crafting',
    'skelly.electronics',
    'skelly.fuel',
    'skelly.inventory',
    'skelly.light-sources',
    'skelly.materials',
    'skelly.natural-world',
  ],
});
