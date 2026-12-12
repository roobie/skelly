import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets from '../assets/manifest.json' with { type: 'json' };

export default packManifest({
  id: 'skelly.melee-classes',
  tier: 'theme',
  content: ['damage-kinds', 'melee-classes', 'melee-sounds'],
  assets,
  json: ['assets/manifest.json'],
});
