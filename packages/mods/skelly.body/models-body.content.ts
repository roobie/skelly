import { itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import * as severed from '../../../tools/content/lib/severed-parts.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.body/things/index.json' with { type: 'json' };
import figuresPlayer from './figures-player.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

// Models the body pack declares for any product: its player figure, the flesh chunks gore leaves and every severed part.
const ownedModels = [
  'flesh_chunk_small',
  'flesh_chunk_medium',
  'flesh_chunk_large',
  'flesh_chunk_strip',
  ...severed.ids,
];

export default itemPresentation(metadata).pack({
  models: usedModels([...index, ...severed.models], [figuresPlayer, { models: ownedModels }]),
});
