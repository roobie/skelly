// What a clearing of the contractor's yard pays: every shelf rolls several tools from the whole kit of a builder's
// trades, so with so many shelves nearly every tool turns up, and the crates hold the small supplies the bundles
// and stacks do not. Weights favour the tools a builder reaches for first; none is left out.
import { item } from '../../../../tools/content/lib/loot-rows.ts';
import { SUPPLIES_TABLE, TOOLS_TABLE } from './ids.ts';

const worn: [number, number] = [0.4, 1];

export default {
  loot: [
    {
      id: TOOLS_TABLE,
      rolls: [3, 5],
      entries: [
        item('hammer', 3, null, worn),
        item('crowbar', 3, null, worn),
        item('hand_saw', 3, null, worn),
        item('screwdriver', 3, null, worn),
        item('wrench', 3, null, worn),
        item('sledgehammer', 2, null, worn),
        item('blowtorch', 1, null, worn),
        item('hacksaw', 2, null, worn),
        item('adjustable_pliers', 2, null, worn),
        item('repair_kit', 2, null, worn),
        item('wire_strippers', 2, null, worn),
        item('whetstone', 2),
        item('gas_canister', 1),
        item('scissor_jack', 1, null, worn),
        item('bottle_jack', 0.5, null, worn),
        item('baseball_bat', 1, null, worn),
        item('kitchen_knife', 1, null, worn),
        item('machete', 1, null, worn),
        item('kabar', 1, null, worn),
      ],
    },
    {
      id: SUPPLIES_TABLE,
      rolls: [6, 10],
      entries: [
        item('wooden_plank', 3, [4, 12]),
        item('sheet_steel', 2, [2, 5]),
        item('sheet_steel_small', 2, [2, 6]),
        item('nail_box', 3),
        item('nails', 3, [10, 30]),
        item('fastener_pack', 3),
        item('hinge_set', 2),
        item('door_bar', 2),
        item('rope', 2),
        item('duct_tape', 1),
        item('scrap_steel', 2, [2, 5]),
      ],
    },
  ],
};
