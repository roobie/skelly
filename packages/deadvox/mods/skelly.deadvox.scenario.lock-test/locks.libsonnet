local rows = import 'tools/jsonnet/lib/rows.libsonnet';

local shedWall = function(keyRow)
  ['........', keyRow, 'WWWDDWWW']
  + rows.repeat('W......W', 4)
  + ['WWWWWWWW'];

local lockedShed = {
  id: 'locked_shed',
  size: [8, 6, 8],
  palette: {
    '.': 'air',
    '#': 'planks',
    W: 'siding_blue',
    R: 'roof',
    D: { furniture: 'wood_door', facing: 'n', lock: { id: 'test_shed', locked: true } },
    K: { furniture: 'key_box', items: [{ item: 'shed_key' }] },
  },
  layers:
    [rows.repeat('########', 8)]
    + [shedWall(keyRow) for keyRow in ['..K.....', '........', '........', '........']]
    + [
      ['........', '........', 'RRRRRRRR'] + rows.repeat('RRRRRRRR', 5),
    ],
};

local content = {
  items: [{
    id: 'shed_key',
    name: 'Shed key',
    category: 'tool',
    size: [1, 1],
    key: { lock: 'test_shed' },
    model: 'shed_key',
    description: "A small key for the shed's door.",
  }],
  templates: [lockedShed],
  layouts: [{
    id: 'lock_test',
    attemptPolicy: (import 'tools/jsonnet/lib/attempt-policy.libsonnet').persistent,
    demo: true,
    bounds: { x0: -16, z0: -16, x1: 16, z1: 16 },
    ground: 0,
    terrain: [],
    buildings: [{ template: 'locked_shed', position: [-2, 0, -1], rotation: 0 }],
    player: { position: [0, 0.5, -1.5], bearing: 180 },
    actors: [],
    woodlands: [],
    tracks: [],
  }],
};

assert std.length([entry.id for entry in content.items if entry.id == lockedShed.palette.K.items[0].item]) == 1 : 'K must place a known key item';
assert lockedShed.size[1] == std.length(lockedShed.layers) : 'template layer count must match size';
content
