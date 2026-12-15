local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local player = (import 'packages/mods/skelly.body/player.jsonnet').player[0];
local actors = (import '../skelly.deadvox.actors/enemies.jsonnet').actors;
local shambler = std.filter(function(row) row.id == 'shambler', actors)[0];
local runner = std.filter(function(row) row.id == 'runner', actors)[0];
local plain = 'w...w..........w...w';
local end = 'wwwww..........wwwww';
local rail = 'w...w....RR....w...w';
local sill = 'w...w....SS....w...w';
local post = 'w...w....PP....w...w';
local wall = 'w...w....WW....w...w';
{
  player: [player + { jumpEffects: { maximumMetresPerSimSecond: 5.6 } }],
  actors: [runner + {
    attributes+: { agility: 200 },
    speed: shambler.speed + { attributes: { agility: { exponent: 1 } } },
    chaseMotion: shambler.chaseMotion,
  }],
  furniture: [
    { id: 'movement_rail', name: 'Rail', size: [2, 3, 1], color: '#b7b0a1', massKg: 100, material: 'steel', breach: { minimumStrength: 100, durability: 1000 }, solidFill: 1, shape: [{ position: [0, 0, 0], size: [2, 3, 1] }] },
    { id: 'movement_sill', name: 'Sill', size: [2, 2, 1], color: '#a6a296', massKg: 100, material: 'steel', breach: { minimumStrength: 100, durability: 1000 }, solidFill: 1, shape: [{ position: [0, 0, 0], size: [2, 2, 1] }] },
    { id: 'movement_post', name: 'Post', size: [2, 4, 1], color: '#969384', massKg: 100, material: 'steel', breach: { minimumStrength: 100, durability: 1000 }, solidFill: 1, shape: [{ position: [0, 0, 0], size: [2, 4, 1] }] },
    { id: 'movement_wall', name: 'Wall', size: [2, 5, 1], color: '#85806f', massKg: 100, material: 'steel', breach: { minimumStrength: 100, durability: 1000 }, solidFill: 1, shape: [{ position: [0, 0, 0], size: [2, 5, 1] }] },
  ],
  templates: [{
    id: 'test_house_movement_look', size: [20, 6, 32],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    palette: {
      '.': 'air', f: 'plank_floor', m: 'concrete', w: 'chain_link',
      R: { furniture: 'movement_rail', facing: 'n', fixed: true },
      S: { furniture: 'movement_sill', facing: 'n', fixed: true },
      P: { furniture: 'movement_post', facing: 'n', fixed: true },
      W: { furniture: 'movement_wall', facing: 'n', fixed: true },
    },
    layers: [
      [
        'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
        'fffffmmffffffmmfffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
        'fffffmmffffffmmfffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
        'fffffmmffffffmmfffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
        'fffffmmffffffmmfffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
        'fffffmmffffffmmfffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
        'fffffmmffffffmmfffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
        'fffffmmffffffmmfffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff', 'ffffffffffffffffffff',
      ],
      [
        'wwwww..........wwwww', 'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w',
        'w...w..........w...w', 'w...w..........w...w', wall, 'w...w..........w...w',
        'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w',
        post, 'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w',
        'w...w..........w...w', 'w...w..........w...w', sill, 'w...w..........w...w',
        'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w',
        rail, 'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w',
        'w...w..........w...w', 'w...w..........w...w', 'w...w..........w...w', 'wwwww..........wwwww',
      ],
      [end, plain, plain, plain, plain, plain, wall, plain,
       plain, plain, plain, plain, post, plain, plain, plain,
       plain, plain, sill, plain, plain, plain, plain, plain,
       rail, plain, plain, plain, plain, plain, plain, end],
      [end, plain, plain, plain, plain, plain, wall, plain,
       plain, plain, plain, plain, post, plain, plain, plain,
       plain, plain, plain, plain, plain, plain, plain, plain,
       rail, plain, plain, plain, plain, plain, plain, end],
      [end, plain, plain, plain, plain, plain, wall, plain,
       plain, plain, plain, plain, post, plain, plain, plain,
       plain, plain, plain, plain, plain, plain, plain, plain,
       plain, plain, plain, plain, plain, plain, plain, end],
      [end, plain, plain, plain, plain, plain, wall, plain,
       plain, plain, plain, plain, plain, plain, plain, plain,
       plain, plain, plain, plain, plain, plain, plain, plain,
       plain, plain, plain, plain, plain, plain, plain, end],
    ],
  }],
  layouts: [layout + {
    id: 'testHouseMovementLook',
    buildings: layout.buildings + [{ template: 'test_house_movement_look', position: [-12, 20.5, 14], rotation: 0 }],
    player: { position: [-7, 21, 29.25], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
    actors: [
      { type: 'shambler', position: [-10.75, 21, 15.25], chance: 1 },
      { type: 'runner', position: [-3.25, 21, 15.25], chance: 1 },
    ],
  }],
}
