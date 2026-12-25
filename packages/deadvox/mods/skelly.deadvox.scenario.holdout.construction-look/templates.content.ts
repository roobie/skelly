// The contractor's laydown: what the yard keeps back for the men on the building, set out as the trades left it.
// Each template is one curated row, twenty metres long with its aisle, and `starts.content.ts`, `stockyard`, stands
// them one behind another: tool shelves, supply crates, board bundles two high, sheet stacks and cement on
// pallets. A cell is half a metre and a piece fills its whole footprint with its palette letter. A bundle holds no
// more than its stockpile takes, so the thousands of planks are many bundles, not one container; see
// `packages/mods/skelly.basic-recipes/basic-recipes-furniture.jsonnet`, `board_stack`, and
// `packages/mods/skelly.structures/structures-furniture.jsonnet`, `sheet_metal_stack`.
import { SUPPLIES_TABLE, TOOLS_TABLE } from './ids.ts';

const planksPerBundle = 32;
const sheetsPerStack = { large: 16, small: 8 };

const dirt = '________________________________________';
const air = '........................................';
const shelves = '.SS..SS..SS..SS..SS..SS..SS..SS..SS..SS.';
const crates = '.kk..kk..kk..kk..kk..kk..kk..kk..kk..kk.';
const bundles = '.bb..bb..bb..bb..bb..bb..bb..bb..bb..bb.';
const sheets = '.mmm.mmm.mmm.mmm.mmm.mmm.mmm.mmm.mmm.mmm';
const pallets = '.ccc..ccc..ccc..ccc..ccc..ccc..ccc..ccc.';

const lootContext = { usage: ['Industrial'], tier: 'Tier2' };
const ground = { '.': 'air', _: 'dirt' };
const bundle = { furniture: 'board_stack', facing: 'n', items: [{ item: 'wooden_plank', count: planksPerBundle }] };

export default {
  templates: [
    {
      id: 'construction_laydown_shelves',
      lootContext,
      size: [40, 5, 3],
      palette: { ...ground, S: { furniture: 'shelf', facing: 's', loot: TOOLS_TABLE } },
      layers: [
        [dirt, dirt, dirt],
        [shelves, air, air],
        [shelves, air, air],
        [shelves, air, air],
        [shelves, air, air],
      ],
    },
    {
      id: 'construction_laydown_crates',
      lootContext,
      size: [40, 3, 4],
      palette: { ...ground, k: { furniture: 'crate', loot: SUPPLIES_TABLE } },
      layers: [
        [dirt, dirt, dirt, dirt],
        [crates, crates, air, air],
        [crates, crates, air, air],
      ],
    },
    {
      id: 'construction_laydown_boards',
      lootContext,
      size: [40, 3, 6],
      palette: { ...ground, b: bundle },
      layers: [
        [dirt, dirt, dirt, dirt, dirt, dirt],
        [bundles, bundles, bundles, bundles, air, air],
        [bundles, bundles, bundles, bundles, air, air],
      ],
    },
    {
      id: 'construction_laydown_sheets',
      lootContext,
      size: [40, 2, 5],
      palette: {
        ...ground,
        m: {
          furniture: 'sheet_metal_stack',
          items: [
            { item: 'sheet_steel', count: sheetsPerStack.large },
            { item: 'sheet_steel_small', count: sheetsPerStack.small },
          ],
        },
      },
      layers: [
        [dirt, dirt, dirt, dirt, dirt],
        [sheets, sheets, sheets, air, air],
      ],
    },
    {
      id: 'construction_laydown_cement',
      lootContext,
      size: [40, 3, 4],
      palette: { ...ground, c: { furniture: 'site_cement_pallet', facing: 'n' } },
      layers: [
        [dirt, dirt, dirt, dirt],
        [pallets, pallets, air, air],
        [pallets, pallets, air, air],
      ],
    },
  ],
};
