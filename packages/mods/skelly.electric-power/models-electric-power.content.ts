import { itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.electric-power/things/index.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };
import thermalPlant from './thermal-plant.json' with { type: 'json' };

export default itemPresentation(metadata, {
  exciter_brush_set: ['mineral', 'metal', 'metal', 'metal'],
  field_fuse: ['mineral', 'metal', 'paper', 'metal'],
}).pack({ models: usedModels(index, [thermalPlant]) });
