// The plant the holdout restores and the stores that keep its spares (`packages/deadvox/docs/holdout.md`, "Supplies
// and progression"). The lamp is fixed beside the module, so whether the module produces shows from the door.
local context = { usage: ['Industrial'], tier: 'Tier1' };
local hall(id, size, palette, floor, rooms, top, entrance, joists=null, roof=null) = {
  id: id,
  lootContext: context,
  size: size,
  palette: { '.': 'air', '#': 'brick', J: 'steel_joist', k: 'concrete', D: { furniture: 'wood_door' } } + palette,
  layers: [floor] + rooms + [top] + (if joists == null then [] else [joists]) + [if roof == null then floor else roof],
  access: { ground: 'ground', entrance: entrance, storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
};
// The hall as a map piece, so an assembly can set it beside other buildings: the home compound sets it beside the
// shelter plot. Each block it is drawn in keeps its own binding in the plant's style, and every cell of its box is
// claimed, air included. '_' is reserved circulation: the aisle from the door to the module's face stays clear, so
// the entrance always has room for a body.
local style = 'holdout_plant';
local materials = {
  air: { role: 'opening', material: 'opening' },
  brick: { role: 'shell', material: 'walls' },
  concrete: { role: 'support', material: 'footing' },
  steel_joist: { role: 'support', material: 'joists' },
  steel_beam_x: { role: 'support', material: 'beams' },
};
local asPiece(template) = {
  local blocks = template.palette,
  local claim(mark) =
    if mark == '_' then 'R'
    else if blocks[mark] == 'air' || (std.isObject(blocks[mark]) && std.objectHas(blocks[mark], 'groundLoot')) then 'A'
    else 'S',
  id: template.id,
  size: template.size,
  style: style,
  lootContext: template.lootContext,
  palette: {
    [mark]: if std.isString(blocks[mark]) then materials[blocks[mark]] else blocks[mark]
    for mark in std.objectFields(blocks)
  },
  layers: template.layers,
  ownership: { layers: [
    [std.join('', [claim(mark) for mark in std.stringChars(row)]) for row in layer]
    for layer in template.layers
  ] },
  anchors: {},
  ports: [],
};
local drawn = hall(
  'holdout_power_plant_hall',
  [12, 7, 9],
  {
    T: { furniture: 'turbo_generator', facing: 's', fixed: true },
    E: { furniture: 'electric_lamp', fixed: true },
    B: 'steel_beam_x',
    '_': 'air',
  },
  [
    '############',
    '#kkkkkkkkkk#',
    '#kkkkkkkkkk#',
    '#kkkkkkkkkk#',
    '#kkkkkkkkkk#',
    '#kkkkkkkkkk#',
    '#kkkkkkkkkk#',
    '#kkkkkkkkkk#',
    '############',
  ],
  [[
    '############',
    '#........E.#',
    '#..........#',
    '#...TTTT...#',
    '#...TTTT...#',
    '#....__....#',
    '#....__....#',
    '#....__....#',
    '#####DD#####',
  ] for _ in std.range(1, 3)],
  [
    '############',
    '#..........#',
    '#..........#',
    '#..........#',
    '#..........#',
    '#....__....#',
    '#....__....#',
    '#....__....#',
    '#####DD#####',
  ],
  [6, 1, 7],
  joists=[
    'JJJJJJJJJJJJ',
    'J..........J',
    'BBBBBBBBBBBB',
    'J..........J',
    'J..........J',
    'J..........J',
    'BBBBBBBBBBBB',
    'J..........J',
    'JJJJJJJJJJJJ',
  ],
  roof=[
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
    'JJJJJJJJJJJJ',
  ],
);
local plantHall = asPiece(drawn);
// A floodlight fixed on a concrete pad, for a placement to stand in the open on the plant's grid.
local floodlightPad = asPiece({
  id: 'holdout_floodlight_pad',
  lootContext: context,
  size: [2, 5, 2],
  palette: { k: 'concrete', F: { furniture: 'floodlight', facing: 'n', fixed: true } },
  layers: [['kk', 'kk']] + [['FF', 'FF'] for _ in std.range(1, 4)],
});
// Worn hand saw and hammer left on a concrete apron beside the hall door, so every Holdout run can reach basic
// carpentry tools without promising bulk stock (`packages/deadvox/docs/holdout.md`, "Home compound").
local yardToolsPad = asPiece({
  id: 'holdout_yard_tools',
  lootContext: context,
  size: [3, 5, 3],
  palette: {
    k: 'concrete',
    '.': 'air',
    T: {
      groundLoot: {
        kind: 'fixed',
        items: [
          { item: 'hand_saw', condition: 0.45 },
          { item: 'hammer', condition: 0.45 },
        ],
      },
    },
  },
  layers: [['kkk', 'kkk', 'kkk'], ['...', '.T.', '...']] + [['...', '...', '...'] for _ in std.range(2, 4)],
});
// The hall alone, for a site that places the plant without the home around it.
local plant = {
  id: 'holdout_power_plant',
  lootContext: context,
  eligibility: { settlementKinds: ['rural'] },
  size: plantHall.size,
  slots: [{
    id: 'hall', at: [0, 0, 0], size: plantHall.size, turn: 0,
    choices: [{ ref: { kind: 'piece', id: plantHall.id }, weight: 1 }],
  }],
  joins: [],
  anchors: {},
  ports: [],
  access: drawn.access,
};
// The plant's stores are the shared works stores, racked for a power station: spares on one shelf and in a crate
// beside the aisle, general workshop stock on the other shelf. Every piece is rolled, so a run promises none of it; see
// `packages/deadvox/docs/holdout.md`, "Supplies and progression".
local works = import '../skelly.deadvox.buildings/works-stores.libsonnet';
local stocked = {
  S: { furniture: 'shelf', facing: 'n', loot: 'plant_spares' },
  a: { furniture: 'shelf', facing: 'n', loot: 'hardware_store_stock' },
  c: { furniture: 'crate', loot: 'plant_spares' },
};
local rackingFloor = [
  '....__....',
  '....__....',
  '..cc__....',
  '..cc__....',
  '....__....',
  '.________.',
  '.________.',
  '.SS....aa.',
];
local rackingTop = [
  '....__....',
  '....__....',
  '....__....',
  '....__....',
  '....__....',
  '.________.',
  '.________.',
  '.SS....aa.',
];
// A stores answering the works stores brief with this racking's marks, so a look can stock its own.
local storesOf(id, things) = {
  local racking = works.racking(id + '_racking', [rackingFloor, rackingFloor, rackingTop, rackingTop], things),
  racking: racking,
  answer: works.answer(id, racking.id),
};
local stores = storesOf('holdout_plant_stores', stocked);
{
  mapStyle: {
    id: style,
    bindings: {
      [materials[block].material]: { role: materials[block].role, block: block }
      for block in std.objectFields(materials)
    },
  },
  plantHall: plantHall,
  floodlightPad: floodlightPad,
  yardToolsPad: yardToolsPad,
  plant: plant,
  hall: hall,
  stocked: stocked,
  storesOf:: storesOf,
  storesRacking: stores.racking,
  stores: stores.answer,
}
