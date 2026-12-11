import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.senses',
  tier: 'theme',
  content: ['senses'],
  dependencies: ['skelly.sound-families'],
});
