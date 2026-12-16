import { glb, itemPresentation } from '../../../tools/content/lib/item-presentation.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';
import index from '../../skelly-assets/built/skelly.wearables/things/index.json' with { type: 'json' };
import metadata from './presentation/item-materials.json' with { type: 'json' };
import wearables from './wearables-items.json' with { type: 'json' };

// Worn looks that other packs' items attach; the wearables pack owns and declares them.
const wornLooks = [
  'baseball_cap',
  'school_backpack_worn',
  'school_backpack_worn_jacket',
  'hiking_backpack_worn',
  'hiking_backpack_worn_jacket',
  'fanny_pack_worn',
  'fanny_pack_worn_jacket',
];

// One shell per finger bone and per thumb bone: `index`, `index2`, `index3` and so on.
const gloveBones = Object.fromEntries(
  ['index', 'middle', 'ring', 'little', 'thumb'].flatMap((digit) =>
    ['', '2', '3'].map((suffix) => [`leather_gloves_worn_${digit}${suffix}`, ['organic']]),
  ),
);

export default itemPresentation(metadata, {
  riot_helmet_view: ['glass', 'polymer'],
  stab_vest: ['cloth', 'cloth'],
  hoodie: ['cloth', 'polymer'],
  jacket: ['cloth', 'polymer'],
  jeans: ['cloth'],
  rubber_boots: ['polymer', 'polymer'],
  school_backpack_worn: ['cloth', 'polymer', 'polymer'],
  school_backpack_worn_jacket: ['cloth', 'polymer', 'polymer'],
  fanny_pack_worn: ['cloth', 'polymer'],
  fanny_pack_worn_jacket: ['cloth', 'polymer'],
  utility_vest: ['cloth', 'polymer'],
  utility_vest_worn: ['cloth', 'cloth'],
  utility_vest_worn_jacket: ['cloth', 'cloth'],
  stab_vest_worn: ['cloth', 'polymer'],
  stab_vest_worn_jacket: ['cloth', 'polymer'],
  baseball_cap: ['cloth', 'polymer'],
  hoodie_worn_body: ['cloth', 'polymer'],
  hoodie_worn_fore: ['cloth', 'polymer'],
  hoodie_worn_upper: ['cloth'],
  combat_boots_worn_foot: ['polymer', 'cloth', 'polymer', 'cloth'],
  combat_boots_worn_shaft: ['cloth', 'polymer', 'cloth'],
  leather_gloves_worn_palm: ['organic', 'cloth'],
  bronze_helmet: ['metal', 'cloth'],
  conical_helm: ['metal', 'organic', 'organic'],
  corinthian_helm: ['metal', 'cloth'],
  ninja_hood: ['cloth', 'cloth', 'cloth'],
  leather_jacket_worn_body: ['organic', 'metal'],
  leather_jacket_worn_fore: ['organic'],
  leather_jacket_worn_upper: ['organic'],
  wizard_hat: ['cloth', 'metal'],
  ...gloveBones,
}).pack({
  models: [glb('stab_vest'), glb('riot_helmet_view'), ...usedModels(index, [wearables, { models: wornLooks }])],
});
