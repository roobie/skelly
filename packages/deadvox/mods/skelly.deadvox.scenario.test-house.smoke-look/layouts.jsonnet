local fire = import '../skelly.deadvox.scenario.test-house.fire-look/layouts.jsonnet';
local smallFloor = ['kkkkkk', 'kkkkkk', 'kkkkkk', 'kkkkkk', 'kkkkkk', 'kkkkkk'];
local smallWall = ['kkkkkk', 'k....k', 'k....k', 'k....k', 'k....k', 'kkkkkk'];
local smallPatch = ['kkkkkk', 'kkkkkk', 'kkrrkk', 'kkrrkk', 'kkkkkk', 'kkkkkk'];
local mediumFloor = [
  'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkk',
];
local mediumWall = [
  'kkkkkkkkkkkkkkkkkk',
  'k................k', 'k................k', 'k................k', 'k................k',
  'k................k', 'k................k', 'k................k', 'k................k',
  'k................k', 'k................k', 'k................k', 'k................k',
  'k................k', 'k................k', 'k................k', 'k................k',
  'kkkkkkkkkkkkkkkkkk',
];
local largeFloor = [
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
];
local largeWall = [
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'k................................k', 'k................................k', 'k................................k', 'k................................k',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
];
{
  templates: [{
    id: 'smoke_room_small', size: [6, 13, 6],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    palette: { '.': 'air', k: 'concrete', t: 'plank_wall', r: 'plank_floor', d: { furniture: 'wood_door', facing: 'n', wear: 0 } },
    layers: [
      smallFloor,
      ['kkkkkk', 'kt...k', 'k....k', 'k....k', 'k....k', 'kkddkk'],
      ['kkkkkk', 'k....k', 'k....k', 'k....k', 'k....k', 'kkddkk'],
      ['kkkkkk', 'k....k', 'k....k', 'k....k', 'k....k', 'kkddkk'],
      ['kkkkkk', 'k....k', 'k....k', 'k....k', 'k....k', 'kkddkk'],
      smallWall, smallWall, smallWall,
      smallPatch,
      smallWall, smallWall, smallWall,
      smallPatch,
    ],
  }, {
    id: 'smoke_room_medium', size: [18, 9, 18],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    palette: { '.': 'air', k: 'concrete' },
    layers: [mediumFloor, mediumWall, mediumWall, mediumWall, mediumWall, mediumWall, mediumWall, mediumWall, mediumFloor],
  }, {
    id: 'smoke_room_large', size: [34, 9, 34],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    palette: { '.': 'air', k: 'concrete' },
    layers: [largeFloor, largeWall, largeWall, largeWall, largeWall, largeWall, largeWall, largeWall, largeFloor],
  }, {
    id: 'smoke_window_wall', size: [10, 9, 1],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    palette: { '.': 'air', k: 'concrete', w: { furniture: 'clear_casement_window', facing: 'n', wear: 0 } },
    layers: [
      ['kkkkkkkkkk'], ['kwwwkkkkkk'], ['kwwwkkkkkk'], ['kwwwkkkkkk'],
      ['kkkkkkkkkk'], ['kkkkkwwwkk'], ['kkkkkwwwkk'], ['kkkkkwwwkk'], ['kkkkkkkkkk'],
    ],
  }, {
    id: 'smoke_floor_labels', size: [36, 4, 1],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    palette: { '.': 'air', k: 'concrete', s: { furniture: 'smoke_label_small' }, m: { furniture: 'smoke_label_medium' }, l: { furniture: 'smoke_label_large' } },
    layers: [
      ['kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk'],
      ['ss..........mm....................ll'],
      ['ss..........mm....................ll'],
      ['ss..........mm....................ll'],
    ],
  }],
  layouts: [fire.layouts[0] + {
    id: 'testHouseSmokeLook',
    buildings: fire.layouts[0].buildings + [
      { template: 'smoke_room_small', position: [1, 20.5, 14], rotation: 0 },
      { template: 'smoke_room_medium', position: [7, 20.5, 14], rotation: 0 },
      { template: 'smoke_room_large', position: [18, 20.5, 14], rotation: 0 },
      { template: 'smoke_window_wall', position: [1, 20.5, 20], rotation: 0 },
      { template: 'smoke_floor_labels', position: [1, 20.5, 32], rotation: 0 },
    ],
    actors: [
      { type: 'shambler', position: [2.5, 21, 15], chance: 1 },
      { type: 'shambler', position: [-3.5, 21, 16], chance: 1 },
    ],
    player: { position: [-0.5, 21, 17.5], bearing: 70 },
  }],
}
