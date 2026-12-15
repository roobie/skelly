import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.inventory',
  tier: 'theme',
  content: ['compression', 'inventory', 'inventory-items', 'item-wear'],
});
