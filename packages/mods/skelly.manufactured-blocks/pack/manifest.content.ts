import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.manufactured-blocks',
  tier: 'theme',
  content: ['manufactured-blocks'],
  dependencies: ['skelly.natural-world', 'skelly.building-blocks'],
});
