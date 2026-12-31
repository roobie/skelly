local planks(count) = [{ item: 'wooden_plank', count: count }];
local nails(count) = [{ item: 'nails', count: count }];
// The authoring default for a placement recipe's review order (`docs/jsonnet.md` owns the boundary): the field is
// still authored on every placement row, so compiled content always names it (`placementReviewOrder` in
// `RecipeSchema`), and an item-result row carries none.
local placementOrder(result, order) =
  if std.objectHas(result, 'item') then {} else { placementReviewOrder: if order == null then 'review-first' else order };
local work(id, result, minutes, components, order=null) = {
  id: id,
  category: 'fixtures',
  tags: ['wood', 'carpentry'],
  searchTerms: ['build', 'fortify'],
  result: result + { count: 1 },
  timeGameMinutes: minutes,
  coreStage: 1,
  skillUnlock: { skill: 'crafting', level: 0 },
  skills: { crafting: 0 },
  qualities: { hammering: 1, sawing: 1 },
  components: components,
} + placementOrder(result, order);
local repair(id, target, minutes) = work(id, { item: 'wooden_plank' }, minutes, [planks(1), nails(2)]) + {
  category: 'repair_structures',
  kind: 'repair',
  qualities: { repairing: 1 },
  repair: target + { skill: 'crafting', amount: 20, perSkill: 10 },
};
{
  recipes: [
    // Fills and covers fit existing gaps, so they pick their spots before the review; the free-standing floor, door
    // and shelf weigh inputs and time first, so they keep the review-first default.
    work('build_plank_wall', { block: 'plank_wall' }, 10, [planks(2), nails(4)], 'spot-first'),
    work('build_plank_floor', { block: 'plank_floor' }, 5, [planks(1), nails(2)]),
    work('build_timber_beam', { block: 'timber_beam_x' }, 5, [planks(1), nails(2)]) + {
      facingBlocks: { x: 'timber_beam_x', z: 'timber_beam_z' },
    },
    work('build_wood_door', { entity: 'improvised_wood_door' }, 30, [
      planks(6), nails(12), [{ item: 'hinge_set', count: 1 }],
    ]),
    work('build_wood_shelf', { entity: 'shelf' }, 30, [planks(4), nails(12)]),
    work('build_workbench', { entity: 'workbench' }, 45, [planks(6), nails(12)]),
    // Laid by hand from what lies about, so it takes no tool and is known from the start.
    work('build_fire_pit', { entity: 'fire_pit' }, 15, [
      [{ item: 'rubble_stone', count: 12 }], [{ item: 'stick', count: 4 }],
    ]) + { tags: ['wood'], searchTerms: ['build', 'fire'], coreStage: 0, qualities: {} },
    work('board_up_door', { boarding: 'wood_door_boarding' }, 20, [planks(3), nails(12)], 'spot-first'),
    work('board_up_window', { boarding: 'wood_window_boarding' }, 25, [planks(4), nails(16)], 'spot-first'),
    // Planks sawn into battens carry the sheet clear of the frame.
    work('panel_window', { boarding: 'sheet_window_panel' }, 30, [
      [{ item: 'sheet_steel', count: 1 }], planks(2), nails(16),
    ], 'spot-first') + { tags: ['metal', 'wood'] },
    work('hang_window_curtain', { boarding: 'window_curtain' }, 10, [
      [{ item: 'rag', count: 6 }], [{ item: 'nylon_cord', count: 1 }], nails(2),
    ], 'spot-first') + { tags: ['textile'], qualities: { hammering: 1 } },
    repair('repair_plank_wall', { block: 'plank_wall' }, 15),
    repair('repair_plank_floor', { block: 'plank_floor' }, 15),
    repair('repair_improvised_wood_door', { entity: 'improvised_wood_door' }, 15),
    repair('repair_wood_shelf', { entity: 'shelf' }, 15),
  ],
}
