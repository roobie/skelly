import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.camp',
  tier: 'product',
  content: ['camp', 'item-economy'],
  dependencies: [
    'skelly.building-blocks',
    'skelly.crafting',
    'skelly.deadvox.actors',
    'skelly.deadvox.loot',
    'skelly.firearms',
    'skelly.inventory',
    'skelly.keys',
    'skelly.manufactured-blocks',
    'skelly.medicine',
    'skelly.natural-world',
    'skelly.packaged-foods',
    'skelly.readables',
    'skelly.structures',
  ],
});
