import { packManifest } from '../../../../../tools/content/lib/pack-manifest.ts';

export default packManifest({
  id: 'skelly.deadvox.rural-sites',
  tier: 'product',
  content: [
    'furniture-medical',
    'item-economy',
    'rural-medical-fixtures',
    'rural-medical',
    'rural-police-fixtures',
    'rural-police',
    'rural-site-plots',
    'rural-substation-fixtures',
    'rural-substation',
    'templates-medical',
  ],
  dependencies: [
    'skelly.body',
    'skelly.building-blocks',
    'skelly.crafting',
    'skelly.deadvox.actors',
    'skelly.deadvox.buildings',
    'skelly.deadvox.loot',
    'skelly.deadvox.site-generation',
    'skelly.household-electrical',
    'skelly.inventory',
    'skelly.keys',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
    'skelly.structures',
  ],
});
