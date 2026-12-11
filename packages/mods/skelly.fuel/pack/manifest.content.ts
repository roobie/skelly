import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.fuel',
  tier: 'theme',
  content: ['fuel-items'],
  dependencies: ['skelly.inventory', 'skelly.natural-world'],
});
