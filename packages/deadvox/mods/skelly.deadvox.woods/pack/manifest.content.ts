import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.woods',
  tier: 'product',
  content: ['furniture', 'templates'],
  dependencies: [
    'skelly.building-blocks',
    'skelly.deadvox.loot',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.structures',
  ],
});
