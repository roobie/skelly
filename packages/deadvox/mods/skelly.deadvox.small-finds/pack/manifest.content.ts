import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.small-finds',
  tier: 'product',
  content: ['finds'],
  dependencies: [
    'skelly.deadvox.buildings',
    'skelly.deadvox.camp',
    'skelly.deadvox.loot',
    'skelly.building-blocks',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.structures',
    'skelly.hand-tools',
    'skelly.packaged-foods',
    'skelly.medicine',
    'skelly.firearms',
  ],
});
