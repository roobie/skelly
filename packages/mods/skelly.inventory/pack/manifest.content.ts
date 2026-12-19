import { packManifest } from '../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.inventory',
  tier: 'theme',
  content: ['buoyancy', 'compression', 'inventory', 'inventory-items', 'item-wear'],
});
