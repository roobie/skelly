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
  local claim(mark) = if mark == '_' then 'R' else if blocks[mark] == 'air' then 'A' else 'S',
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
// One of each failure's spare, what makes another and the tools that fit them, so a stores reached is a plant restored.
local spares = [
  { item: 'exciter_brush_set', condition: 1 },
  { item: 'governor_linkage', condition: 1 },
  { item: 'field_fuse', count: 2 },
];
local inputs = [
  { item: 'aa_battery', count: 2 },
  { item: 'copper_wire', count: 2 },
  { item: 'small_spring', count: 2 },
  { item: 'fastener_pack', count: 1 },
  { item: 'scrap_metal', count: 2 },
  { item: 'fuse', count: 2 },
  { item: 'power_cable', count: 1 },
];
local tools = [
  { item: 'screwdriver', condition: 1 },
  { item: 'adjustable_pliers', condition: 1 },
];
// The plant's stores are the shared works stores, racked with the plant's own supplies: the spares on one shelf, the
// inputs and tools on the other, a crate of spares beside the aisle.
local works = import '../skelly.deadvox.buildings/works-stores.libsonnet';
local stocked = {
  S: { furniture: 'shelf', facing: 'n', items: spares, loot: 'plant_spares' },
  a: { furniture: 'shelf', facing: 'n', items: inputs + tools, loot: 'building_tools' },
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
local racking = works.racking('holdout_plant_stores_racking', [rackingFloor, rackingFloor, rackingTop, rackingTop], stocked);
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
  plant: plant,
  hall: hall,
  supplies: { spares: spares, inputs: inputs, tools: tools, stocked: stocked },
  storesRacking: racking,
  stores: works.answer('holdout_plant_stores', racking.id),
}
