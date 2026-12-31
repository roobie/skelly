(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    {
      id: 'scissor_jack',
      name: 'Scissor jack',
      category: 'tool',
      model: 'scissor_jack',
      size: [3, 2],
      description: 'A light screw jack from a car boot. It raises little, slowly.',
      tool: { qualities: { jacking: 1 } },
    },
    {
      id: 'bottle_jack',
      name: 'Bottle jack',
      category: 'tool',
      model: 'bottle_jack',
      size: [2, 3],
      description: 'A hydraulic jack with a short, strong ram.',
      tool: { qualities: { jacking: 2 } },
    },
    {
      id: 'engine_hoist',
      name: 'Engine hoist',
      category: 'tool',
      model: 'engine_hoist',
      size: [4, 6],
      description: 'A wheeled floor crane with a hydraulic boom. It takes two hands and a lot of room.',
      tool: { qualities: { jacking: 3 } },
    },
  ],
  recipes: [
    {
      id: 'make_cargo_tiedowns',
      category: 'tools',
      tags: ['textile'],
      searchTerms: ['cargo space'],
      result: { item: 'cargo_space', count: 1 },
      timeGameMinutes: 5,
      // Known from the start: an unlock at level 0 needs no book and no start kit.
      skillUnlock: { skill: 'crafting', level: 0 },
      skills: { crafting: 0 },
      qualities: { cutting: 1 },
      components: [[{ item: 'nylon_cord', count: 4 }]],
    },
    // Two sheets weigh what the plate does (`packages/deadvox/docs/vehicles.md`, "Places the factory leaves empty").
    {
      id: 'make_load_plate',
      category: 'materials',
      tags: ['metal'],
      searchTerms: [],
      result: { item: 'mounting_plate', count: 1 },
      timeGameMinutes: 25,
      // Any hand with some mechanical practice knows it, as no book teaches it.
      skillUnlock: { skill: 'mechanics', level: 1 },
      skills: { mechanics: 0 },
      qualities: { flame_cutting: 1, hammering: 1 },
      components: [[{ item: 'sheet_steel', count: 2 }]],
      workstation: 'workbench',
    },
  ],
})
