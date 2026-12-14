import { fuelSupply } from '../../../tools/content/lib/fuel-supply.ts';
import { glb, itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.light-sources/things/index.json' with { type: 'json' };
import chemicalLights from '../skelly.chemical-lights/chemical-lights-items.json' with { type: 'json' };
import electricPower from '../skelly.electric-power/electric-power-items.json' with { type: 'json' };
import electronics from '../skelly.electronics/electronics-items.json' with { type: 'json' };
import lightSources from './light-sources-items.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };

const flashlightTweaks = { grip: { at: [0, 0, 0.085] }, anchors: { lens: [0, 0, 0.199] } };

export default itemPresentation(
  metadata,
  {
    glowstick: ['polymer', 'polymer'],
    everburning_torch: ['wood', 'metal', 'fuel', 'cloth', 'wood'],
  },
  {
    lighter: fuelSupply('fuel_fill:fuel_fill'),
    oil_lamp: fuelSupply('fuel_fill:fuel_fill'),
  },
).pack({
  models: [
    { ...glb('glowstick'), emissiveMaterial: 'chemical-light tube' },
    ...usedModels(index, [lightSources, chemicalLights, electricPower, electronics]).map((model) =>
      model.id === 'flashlight' ? { ...model, ...flashlightTweaks } : model,
    ),
  ],
});
