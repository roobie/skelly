import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.body',
  tier: 'theme',
  content: [
    'body',
    'body-sounds',
    'body-synth-sounds',
    'figures-body',
    'figures-player',
    'models-body',
    'player',
    'wear-slots',
    'wield-motions',
  ],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json', 'presentation/item-materials.json'],
  dependencies: ['skelly.melee-classes', 'skelly.inventory'],
});
