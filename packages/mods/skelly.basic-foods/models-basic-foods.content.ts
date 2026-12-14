import { itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.basic-foods/things/index.json' with { type: 'json' };
import packagedFoods from '../skelly.packaged-foods/packaged-foods-items.json' with { type: 'json' };
import basicFoods from './basic-foods-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

const partless = new Set(['canned_beans', 'canned_soup']);

export default itemPresentation(metadata, {
  apple: ['organic', 'wood', 'organic'],
  beans: ['organic', 'organic'],
  soup: ['organic', 'organic'],
}).pack({
  models: usedModels(index, [basicFoods, packagedFoods]).map((model) => {
    if (!partless.has(model.id)) {
      return model;
    }
    const { parts: _parts, ...withoutParts } = model;
    return withoutParts;
  }),
});
