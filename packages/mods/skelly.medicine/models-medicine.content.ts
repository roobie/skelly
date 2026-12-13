import { itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.medicine/things/index.json' with { type: 'json' };
import medicine from './medicine-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

export default itemPresentation(metadata, { bandage: ['cloth', 'paper'] }).pack({
  models: usedModels(index, [medicine]),
});
