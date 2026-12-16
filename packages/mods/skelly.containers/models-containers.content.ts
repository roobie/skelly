import { fuelSupply } from '../../../tools/content/lib/fuel-supply.ts';
import { glb, itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.containers/things/index.json' with { type: 'json' };
import fuel from '../skelly.fuel/fuel-items.json' with { type: 'json' };
import containers from './containers-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

export default itemPresentation(
  metadata,
  {
    lamp_oil_bottle: ['glass', 'metal', 'paper', 'fuel'],
    school_backpack: ['cloth', 'polymer'],
    fanny_pack: ['cloth', 'polymer'],
  },
  { lamp_oil_bottle: fuelSupply('fuel-fill') },
).pack({ models: [glb('lamp_oil_bottle'), ...usedModels(index, [containers, fuel])] });
