{
  id: 'ordinary_reentry',
  kit: [
    { id: 'jeans', item: 'jeans', count: 1, condition: 0.7, destination: { kind: 'worn' } },
    { id: 'sneakers', item: 'sneakers', count: 1, condition: 0.8, destination: { kind: 'worn' } },
    { id: 'hoodie', item: 'hoodie', count: 1, condition: 0.8, destination: { kind: 'worn' } },
    { id: 'beans', item: 'canned_beans', destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } },
    { id: 'matches', item: 'matches', destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } },
    { id: 'bandages', item: 'bandage', count: 2, destination: { kind: 'pocket', parent: 'jeans', pocket: 2 } },
  ],
  wounds: [],
  skills: {},
  attributes: {},
  abilities: [],
  pools: [],
  recipes: ['torch', 'candle', 'repair_kit', 'repair_crowbar', 'repair_brick', 'repair_planks', 'door_bar', 'build_sawhorse', 'make_rope', 'assemble_fastener_pack', 'rag_to_cloth_strip'] + [
    recipe.id for recipe in (import 'packages/mods/skelly.basic-recipes/basic-recipes-construction.jsonnet').recipes
  ] + [
    'cut_sheet_steel_torch', 'cut_sheet_steel_saw', 'cut_small_sheet_steel_torch', 'cut_small_sheet_steel_saw',
  ] + [
    recipe.id
    for recipe in (import 'packages/mods/skelly.basic-recipes/basic-recipes-items.jsonnet').recipes
                  + (import 'packages/mods/skelly.melee/melee-items.jsonnet').recipes
    if std.objectHas(recipe, 'activation') && recipe.activation == 'sharpen'
  ],
  blockedSpawnRadiusMetres: 100,
  spawnAttemptsPerFrame: 16,
}
