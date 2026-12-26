import { glb, itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.electronics/things/index.json' with { type: 'json' };
import electricPower from '../skelly.electric-power/electric-power-items.json' with { type: 'json' };
import electronics from './electronics-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

export default itemPresentation(metadata, {
  broken_clock: ['polymer', 'metal', 'paper', 'glass'],
  broken_toaster: ['metal', 'polymer', 'metal'],
  circuit_board: ['polymer', 'metal', 'polymer', 'metal'],
  cracked_phone: ['polymer', 'glass', 'metal'],
  crystal_focusing_ring: ['metal', 'glass', 'metal'],
  electrical_repair_kit: ['polymer', 'metal', 'polymer', 'metal'],
  glass_bulb: ['glass', 'metal', 'metal'],
  glass_lens: ['glass', 'glass'],
  table_fan: ['metal', 'polymer', 'metal'],
}).pack({
  models: [
    ...[
      'circuit_board',
      'glass_lens',
      'broken_toaster',
      'table_fan',
      'cracked_phone',
      'broken_clock',
      'electrical_repair_kit',
      'glass_bulb',
    ].map(glb),
    ...usedModels(index, [electronics, electricPower]),
  ],
});
