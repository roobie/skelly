import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets from '../assets/manifest.json' with { type: 'json' };

export default packManifest({
  id: 'skelly.natural-world',
  tier: 'theme',
  content: [
    'block-materials',
    'natural-blocks',
    'vegetation',
    'furniture-materials',
    'natural-sounds',
    'sounds-furniture',
    'support',
  ],
  assets,
  json: ['assets/manifest.json'],
  dependencies: ['skelly.audio.impact', 'skelly.materials', 'skelly.melee-classes', 'skelly.sound-families'],
});
