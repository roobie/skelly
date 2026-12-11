import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';
import assets, { releasedFiles } from '../assets/manifest.content.ts';

export default packManifest({
  id: 'skelly.deadvox.actors',
  tier: 'product',
  content: [
    'actors-items',
    'actors-sounds',
    'controls-actors',
    'enemies',
    'enemy-strikes',
    'figures-actors',
    'footstep-sounds',
    'graphics-actors',
    'item-economy',
  ],
  assets: { ...assets, releasedFiles },
  json: ['assets/manifest.json'],
  dependencies: [
    'skelly.building-blocks',
    'skelly.body',
    'skelly.deadvox.loot',
    'skelly.graphics',
    'skelly.inventory',
    'skelly.manufactured-blocks',
    'skelly.melee-classes',
    'skelly.natural-world',
  ],
  overrides: [{ pack: 'skelly.graphics', entry: 'graphics:core' }],
});
