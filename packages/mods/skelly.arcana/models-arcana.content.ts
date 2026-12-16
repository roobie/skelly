import { itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.arcana/things/index.json' with { type: 'json' };
import magicItems from '../skelly.magic/magic-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

export default itemPresentation(metadata, {
  crystal_butt_wand: ['wood', 'organic', 'metal', 'glass'],
  crystal_socket_wand: ['glass', 'metal', 'wood', 'wood'],
  rune_clay_tablet: ['mineral', 'mineral'],
  storage_ring: ['metal', 'glass'],
}).pack({ models: usedModels(index, [magicItems]) });
