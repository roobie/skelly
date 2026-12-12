import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets from '../assets/manifest.json' with { type: 'json' };

export default packManifest({
  id: 'skelly.ui',
  tier: 'theme',
  content: ['ui', 'ui-sounds', 'cursor'],
  assets,
  json: ['assets/manifest.json'],
});
