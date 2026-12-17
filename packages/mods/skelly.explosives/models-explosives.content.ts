import { itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.explosives/things/index.json' with { type: 'json' };
import explosives from './explosives-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

const fragGrenadeParts = {
  lever: { piece: 'lever', launchMetresPerRealSecond: 3, spinDegreesPerRealSecond: 1080, lifetimeRealSeconds: 1.5 },
  pin: { piece: 'pin' },
};

export default itemPresentation(metadata).pack({
  models: usedModels(index, [explosives]).map((model) =>
    model.id === 'frag_grenade' ? { ...model, ...fragGrenadeParts } : model,
  ),
});
