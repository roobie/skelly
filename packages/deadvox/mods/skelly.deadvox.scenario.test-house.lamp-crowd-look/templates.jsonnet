local kit = import 'tools/jsonnet/lib/authored-site-kit.libsonnet';
local walls = [
  'bbbbbbbbbbbb',
  'b..........b',
  'b..........b',
  'b..........b',
  'b..........b',
  'b..........b',
  'b..........b',
  'b..........b',
  'b..........b',
  'bbb......bbb',
];
local raw = {
  id: 'lamp_crowd_room', size: [12, 8, 10],
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  palette: { '.': 'air', b: 'brick', f: 'concrete' },
  layers: [
    ['ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff',
     'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff'],
    walls, walls, walls, walls, walls, walls,
    ['bbbbbbbbbbbb', 'bbbbbbbbbbbb', 'bbbbbbbbbbbb', 'bbbbbbbbbbbb', 'bbbbbbbbbbbb',
     'bbbbbbbbbbbb', 'bbbbbbbbbbbb', 'bbbbbbbbbbbb', 'bbbbbbbbbbbb', 'bbbbbbbbbbbb'],
  ],
};
local ceilingRooms = {
  id: 'lamp_crowd_ceiling_rooms', size: [64, 8, 24],
  lootContext: raw.lootContext,
  palette: raw.palette + {
    L: { furniture: 'lab_fixture', fixed: true },
    U: { furniture: 'fuel_generator', fixed: true },
    J: { furniture: 'main_breaker', fixed: true },
  },
  layers: [
    [std.join('', [
      if y == 0 then 'f'
      else if y == 7 then 'b'
      else if y == 6 && std.member([8, 16], z) && std.member([6, 7, 12, 13, 18, 19, 24, 25, 38, 39, 44, 45, 50, 51, 56, 57], x) then 'L'
      else if (y == 1 || y == 2) && (z == 2 || z == 3) && (x == 2 || x == 3) then 'U'
      else if (y == 1 || y == 2) && z == 2 && x == 5 then 'J'
      else if x == 0 || z == 0 || z == 23 then 'b'
      else if x == 32 && !(z >= 10 && z <= 13 && y <= 5) then 'b'
      else if x == 63 && !(z >= 10 && z <= 13 && y <= 5) then 'b'
      else '.'
      for x in std.range(0, 63)
    ]) for z in std.range(0, 23)] for y in std.range(0, 7)
  ],
};
{ templates: [raw + { ownership: kit.piece(raw).ownership }, ceilingRooms + { ownership: kit.piece(ceilingRooms).ownership }] }
