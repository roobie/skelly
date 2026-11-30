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
{ templates: [raw + { ownership: kit.piece(raw).ownership }] }
