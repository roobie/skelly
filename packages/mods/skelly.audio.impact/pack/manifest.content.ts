import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.audio.impact',
  tier: 'theme',
  content: ['sounds-impact'],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json'],
});
