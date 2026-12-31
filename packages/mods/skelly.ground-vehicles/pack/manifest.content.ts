import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.ground-vehicles',
  tier: 'theme',
  content: [
    'vehicles',
    'troop-carrier',
    'fire-engine',
    'military-truck',
    'ground-vehicles-items',
    'ground-vehicles-sounds',
  ],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: [
    'skelly.audio.impact',
    'skelly.containers',
    'skelly.crafting',
    'skelly.firearms',
    'skelly.fuel',
    'skelly.hand-tools',
    'skelly.inventory',
    'skelly.materials',
    'skelly.natural-world',
  ],
});
