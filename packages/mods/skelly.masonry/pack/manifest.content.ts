import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.masonry',
  tier: 'theme',
  content: ['masonry-repair'],
  dependencies: ['skelly.building-blocks', 'skelly.crafting', 'skelly.materials'],
});
