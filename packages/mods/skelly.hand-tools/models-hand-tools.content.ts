import { glb, itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.hand-tools/things/index.json' with { type: 'json' };
import basicRecipes from '../skelly.basic-recipes/basic-recipes-items.json' with { type: 'json' };
import flameTools from '../skelly.flame-tools/flame-tools-items.json' with { type: 'json' };
import groundVehicles from '../skelly.ground-vehicles/ground-vehicles-items.json' with { type: 'json' };
import handTools from './hand-tools-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

const dial = {
  face: 'paint-cream',
  ink: 'plastic-black',
  north: 'plastic-red',
  south: 'plastic-black',
  marks: ['N', 'E', 'S', 'W'],
  markHeight: 0.3,
  needleLength: 0.6,
  needleWidth: 0.2,
};

export default itemPresentation(metadata, {
  sewing_kit: ['polymer', 'cloth', 'metal', 'polymer'],
  digging_stick: ['wood', 'wood', 'mineral'],
  bronze_hammer: ['wood', 'metal', 'organic'],
  primitive_axe: ['wood', 'mineral', 'organic'],
}).pack({
  models: [
    glb('sewing_kit'),
    ...usedModels(index, [handTools, basicRecipes, flameTools, groundVehicles]).map((model) =>
      model.id === 'compass' ? { ...model, dial } : model,
    ),
  ],
});
