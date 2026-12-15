import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.bestiary',
  tier: 'product',
  content: ['enemies-bestiary', 'figures-bestiary'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json'],
  dependencies: ['skelly.deadvox.actors'],
});
