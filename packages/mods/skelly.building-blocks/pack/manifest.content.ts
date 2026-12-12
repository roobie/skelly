import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.building-blocks',
  tier: 'theme',
  content: ['building-blocks'],
  dependencies: ['skelly.natural-world'],
});
