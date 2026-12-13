import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.crafting',
  tier: 'theme',
  content: ['crafting'],
  dependencies: ['skelly.progression'],
});
