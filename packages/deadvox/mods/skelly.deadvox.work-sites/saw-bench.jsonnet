// The saw bench's device and recipes; the piece is in `site-furniture.jsonnet`. Its recipes add to the hand and
// workbench routes to planks and replace none.
local recipe(id, category, tags, result, minutes, unlock, skills, qualities, components) = {
  id: id,
  category: category,
  tags: tags,
  searchTerms: ['saw'],
  result: result,
  timeGameMinutes: minutes,
  skillUnlock: unlock,
  skills: skills,
  qualities: qualities,
  components: components,
};
// Anyone at a powered bench can feed it.
local sawing(id, planks, minutes, components) =
  recipe(id, 'materials', ['wood'], { item: 'wooden_plank', count: planks }, minutes, { skill: 'crafting', level: 0 },
         { crafting: 0 }, {}, components) + { workstation: 'saw_bench' };
{
  powerDevices: [
    {
      id: 'saw_bench', kind: 'consumer', priority: 3, demandWatts: 800,
      hum: { sound: 'fuel_generator_hum', radiusMetres: 40 },
    },
  ],
  recipes: [
    sawing('saw_bench_planks', 6, 4, [[{ item: 'stick', count: 12 }]]),
    sawing('saw_bench_offcuts', 2, 5, [[{ item: 'wood_offcut', count: 6 }], [{ item: 'nails', count: 4 }]]),
    recipe(
      'build_saw_bench', 'fixtures', ['electrical', 'wood'], { entity: 'site_saw_bench', count: 1 }, 45,
      { skill: 'mechanics', level: 1 }, { mechanics: 1 }, { wrenching: 1 },
      [
        [{ item: 'starter_motor_light', count: 1 }],
        [{ item: 'wooden_plank', count: 4 }],
        [{ item: 'sheet_metal_small', count: 1 }],
        [{ item: 'copper_wire', count: 1 }],
        [{ item: 'fastener_pack', count: 1 }],
      ],
    ) + { placementReviewOrder: 'review-first' },
  ],
}
