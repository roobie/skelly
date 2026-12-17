import { itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.structures/things/index.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };
import structures from './structures-items.json' with { type: 'json' };

export default itemPresentation(metadata).pack({ models: usedModels(index, [structures]) });
