import { glb, itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.materials/things/index.json' with { type: 'json' };
import basicRecipes from '../skelly.basic-recipes/basic-recipes-items.json' with { type: 'json' };
import electronics from '../skelly.electronics/electronics-items.json' with { type: 'json' };
import structures from '../skelly.structures/structures-items.json' with { type: 'json' };
import materials from './materials-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

export default itemPresentation(metadata, {
  cloth_bundle: ['cloth', 'cloth'],
  glass_shards: ['glass'],
  rubber_strip: ['polymer', 'polymer'],
  wood_offcut: ['wood', 'wood'],
  log: ['wood', 'wood'],
}).pack({
  models: [
    ...['glass_shards', 'wood_offcut', 'rubber_strip', 'cloth_bundle', 'log'].map(glb),
    ...usedModels(index, [materials, basicRecipes, electronics, structures]),
  ],
});
