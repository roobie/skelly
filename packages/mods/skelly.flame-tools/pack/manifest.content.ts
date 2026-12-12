import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.flame-tools',
  tier: 'theme',
  content: ['flame-tools-items'],
  dependencies: ['skelly.fuel', 'skelly.hand-tools', 'skelly.inventory', 'skelly.natural-world'],
});
