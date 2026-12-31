local recipe(id, category, tags, result, count, minutes, skills, qualities, components) = {
  id: id,
  category: category,
  tags: tags,
  searchTerms: [],
  result: { item: result, count: count },
  timeGameMinutes: minutes,
  skills: skills,
  qualities: qualities,
  components: components,
};
local crafting = { crafting: 0 };
local mechanics = { mechanics: 0 };
local bench = { workstation: 'workbench' };
local core(stage, skill='crafting', level=0) = { coreStage: stage, skillUnlock: { skill: skill, level: level } };

local repair(id, category, tags, item, skill, minutes, qualities, components) =
  recipe(id, category, tags, item, 1, minutes, { [skill]: 0 }, qualities, components) + {
    kind: 'repair',
    repair: { skill: skill, amount: 0.2, perSkill: 0.1 },
  };
// Terrain repair names a block; `amount` and `perSkill` are durability points of that block's material
// (`packages/mods/skelly.natural-world/block-materials.jsonnet`), never fractions as item repair uses.
local repairBlock(id, tags, block, item, amount, perSkill, minutes, components) =
  repair(id, 'repair_structures', tags, item, 'crafting', minutes, { repairing: 1 }, components) + {
    repair: { skill: 'crafting', amount: amount, perSkill: perSkill, block: block },
  };
local mendClothing(item, minutes, patch=[{ item: 'sewing_thread', count: 1 }]) = repair(
  'repair_' + item, 'repair_clothing', ['textile', 'tailoring'], item, 'crafting', minutes, { sewing: 1 },
  [[{ item: 'cloth_strip', count: 1 }], patch],
);

(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    {
      id: 'hand_saw',
      name: 'Hand saw',
      category: 'tool',
      size: [2, 6],
      model: 'hand_saw',
      tool: { qualities: { sawing: 1 } },
      salvageTimeGameMinutes: 5,
      salvage: [{ item: 'scrap_steel', count: 1 }, { item: 'wooden_plank', count: 1 }],
    },
  ],
  recipes: [
    recipe('rag_to_cloth_strip', 'materials', ['textile'], 'cloth_strip', 2, 4, crafting, { cutting: 1 }, [[{ item: 'rag', count: 1 }]]) + core(0),
    recipe('sew_cloth_strip', 'materials', ['textile', 'tailoring'], 'rag', 1, 10, crafting, { sewing: 1 }, [
      [{ item: 'cloth_strip', count: 3 }],
      [{ item: 'sewing_thread', count: 1 }],
    ]),
    recipe('make_rope', 'materials', ['textile'], 'rope', 1, 4, crafting, {}, [[{ item: 'cloth_strip', count: 4 }]]) + core(0),
    recipe('trim_wood_offcut', 'materials', ['wood', 'carpentry'], 'wood_offcut', 2, 5, crafting, { sawing: 1 }, [[{ item: 'wooden_plank', count: 1 }]]) + bench + core(2),
    recipe('make_sewing_kit', 'tools', ['textile'], 'sewing_kit', 1, 12, crafting, { cutting: 1 }, [
      [{ item: 'sewing_thread', count: 1 }],
      [{ item: 'cloth_strip', count: 1 }],
      [{ item: 'fastener_pack', count: 1 }],
    ]),
    recipe('make_sewing_repair_kit', 'tools', ['textile', 'tailoring'], 'sewing_repair_kit', 1, 15, crafting, { sewing: 1 }, [
      [{ item: 'sewing_thread', count: 1 }],
      [{ item: 'cloth_strip', count: 2 }],
      [{ item: 'duct_tape', count: 1 }],
    ]),
    recipe('make_wire_strippers', 'tools', ['metal', 'electrical'], 'wire_strippers', 1, 18, mechanics, { hammering: 1 }, [
      [{ item: 'scrap_steel', count: 1 }],
      [{ item: 'rubber_strip', count: 1 }],
      [{ item: 'fastener_pack', count: 1 }],
    ]) + bench + core(2, 'mechanics', 0),
    recipe('assemble_fastener_pack', 'materials', ['metal'], 'fastener_pack', 2, 6, crafting, { hammering: 1 }, [
      [{ item: 'nails', count: 5 }],
      [{ item: 'scrap_steel', count: 1 }],
    ]) + core(1),
    repair('repair_hammer', 'repair_tools', ['metal'], 'hammer', 'mechanics', 12, { repairing: 1 }, [
      [{ item: 'scrap_steel', count: 1 }],
      [{ item: 'duct_tape', count: 1 }],
    ]) + core(2, 'mechanics', 0),
    mendClothing('jeans', 10),
    mendClothing('cargo_pants', 12),
    mendClothing('hoodie', 12),
    mendClothing('jacket', 15),
    mendClothing('utility_vest', 15),
    mendClothing('stab_vest', 15),
    repair('repair_riot_helmet', 'repair_clothing', [], 'riot_helmet', 'crafting', 15, {}, [[{ item: 'duct_tape', count: 1 }]]),
    mendClothing('hiking_backpack', 16, patch=[{ item: 'nylon_cord', count: 1 }]),
    mendClothing('fanny_pack', 10),
    recipe('make_bandage', 'supplies', ['textile'], 'bandage', 1, 5, crafting, {}, [[{ item: 'cloth_strip', count: 2 }]]),
    recipe('make_taped_armour', 'supplies', ['textile'], 'taped_armour', 1, 30, crafting, {}, [
      [{ item: 'paperback', count: 4 }],
      [{ item: 'duct_tape', count: 2 }],
    ]),
    recipe('repair_kit', 'tools', ['metal', 'textile'], 'repair_kit', 1, 30, { crafting: 1 }, { hammering: 1 }, [
      [{ item: 'scrap_steel', count: 2 }],
      [{ item: 'duct_tape', count: 1 }],
      [{ item: 'rag', count: 2 }],
    ]) + core(1, 'crafting', 1),
    repair('repair_crowbar', 'repair_tools', ['metal'], 'crowbar', 'crafting', 15, { repairing: 1 }, [
      [{ item: 'scrap_steel', count: 1 }],
      [{ item: 'duct_tape', count: 1 }],
    ]) + core(1),
    repairBlock('repair_brick', ['metal'], 'brick', 'scrap_steel', 60, 30, 20, [[{ item: 'scrap_steel', count: 1 }]]) + core(1),
    repairBlock('repair_planks', ['wood', 'carpentry'], 'planks', 'wooden_plank', 20, 10, 15, [[{ item: 'wooden_plank', count: 1 }]]) + core(1),
    // Cutting sheet takes a metal tool, a torch or a metal saw, so each cut is one recipe per tool
    // (`packages/deadvox/SLICE-5.md`, "Bulk stock"). The ratios follow Cataclysm: DDA's sheet metal uncraft.
    recipe('cut_sheet_steel_torch', 'materials', ['metal'], 'sheet_steel_small', 24, 3, crafting, { flame_cutting: 1 }, [[{ item: 'sheet_steel', count: 1 }]]) + core(1),
    recipe('cut_sheet_steel_saw', 'materials', ['metal'], 'sheet_steel_small', 24, 3, crafting, { metal_sawing: 1 }, [[{ item: 'sheet_steel', count: 1 }]]) + core(1),
    recipe('cut_small_sheet_steel_torch', 'materials', ['metal'], 'scrap_steel', 5, 1, crafting, { flame_cutting: 1 }, [[{ item: 'sheet_steel_small', count: 1 }]]) + core(1),
    recipe('cut_small_sheet_steel_saw', 'materials', ['metal'], 'scrap_steel', 5, 1, crafting, { metal_sawing: 1 }, [[{ item: 'sheet_steel_small', count: 1 }]]) + core(1),
  ] + (import 'tools/jsonnet/lib/sharpen-recipes.libsonnet').sharpenRecipes(
    (import 'packages/mods/skelly.hand-tools/hand-tools-items.jsonnet').items,
  ),
})
