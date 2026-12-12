import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.graphics',
  tier: 'theme',
  content: ['graphics', 'look', 'fonts'],
  assets,
  json: ['assets/manifest.json'],
});
