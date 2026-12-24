// The workshop machines' devices and recipes; the pieces are in `site-furniture.jsonnet`. Their recipes add to hand and
// workbench routes and replace none. The fridge, a household piece, is built by the same pattern.
local recipe(id, category, tags, result, minutes, unlock, skills, qualities, components, searchTerm) = {
  id: id,
  category: category,
  tags: tags,
  searchTerms: [searchTerm],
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
         { crafting: 0 }, {}, components, 'saw') + { workstation: 'saw_bench' };
// Building a machine is work for someone who knows the trade.
local building(id, tags, entity, level, qualities, components, searchTerm, minutes) =
  recipe(id, 'fixtures', tags, { entity: entity, count: 1 }, minutes, { skill: 'mechanics', level: level },
         { mechanics: level }, qualities, components, searchTerm) + { placementReviewOrder: 'review-first' };
{
  powerDevices: [
    {
      id: 'saw_bench', kind: 'consumer', priority: 3, demandWatts: 800,
      hum: { sound: 'fuel_generator_hum', radiusMetres: 40 },
    },
    // More than one fuel generator gives, so running it is a reason to restore the plant.
    {
      id: 'furnace', kind: 'consumer', priority: 3, demandWatts: 1500,
      hum: { sound: 'fuel_generator_hum', radiusMetres: 15 },
    },
  ],
  recipes: [
    sawing('saw_bench_planks', 6, 4, [[{ item: 'stick', count: 12 }]]),
    sawing('saw_bench_offcuts', 2, 5, [[{ item: 'wood_offcut', count: 6 }], [{ item: 'nails', count: 4 }]]),
    building(
      'build_saw_bench', ['electrical', 'wood'], 'site_saw_bench', 1, { wrenching: 1 },
      [
        [{ item: 'starter_motor_light', count: 1 }],
        [{ item: 'wooden_plank', count: 4 }],
        [{ item: 'sheet_steel_small', count: 1 }],
        [{ item: 'copper_wire', count: 1 }],
        [{ item: 'fastener_pack', count: 1 }],
      ],
      'saw', 45,
    ),
    // A nail a scrap is the most that closes no loop: assembled fastener packs, taken apart, give scrap for nails.
    recipe('furnace_nails', 'materials', ['metal'], { item: 'nails', count: 10 }, 10, { skill: 'crafting', level: 0 },
           { crafting: 0 }, {}, [[{ item: 'scrap_steel', count: 10 }]], 'furnace') + { workstation: 'furnace' },
    building(
      'build_furnace', ['electrical', 'metal'], 'site_furnace', 2, { screwing: 1 },
      [
        [{ item: 'sheet_steel', count: 1 }],
        [{ item: 'scrap_steel', count: 8 }],
        [{ item: 'copper_wire', count: 4 }],
        [{ item: 'fuse', count: 2 }],
      ],
      'furnace', 60,
    ),
    // Its take-apart gives back no more sheet than goes in; the starter motor serves as the compressor.
    building(
      'build_fridge', ['electrical', 'metal'], 'fridge', 2, { screwing: 1 },
      [
        [{ item: 'sheet_steel', count: 1 }],
        [{ item: 'sheet_steel_small', count: 16 }],
        [{ item: 'starter_motor_light', count: 1 }],
        [{ item: 'copper_wire', count: 4 }],
        [{ item: 'fastener_pack', count: 1 }],
      ],
      'fridge', 60,
    ),
  ],
}
