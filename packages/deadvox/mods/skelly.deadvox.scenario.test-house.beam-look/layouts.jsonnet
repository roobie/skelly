local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local palette = { '.': 'air', k: 'concrete', s: 'steel_beam_x', d: 'slab_deck' };
local buildPosts = ['k.k..', '.....', '..k..', '.....', 'k...k'];
local buildLayer(layer, footing) =
  local edge = if footing then 'kk' else '..';
  local rim = std.repeat([std.repeat(if footing then 'k' else '.', 9)], 2);
  rim + [edge + row + edge for row in layer] + rim;
local narrowWall = [
  'k.....................k', 'k.....................k', 'k.....................k', 'k.....................k',
  'k.....................k', 'k.....................k', 'k.....................k',
];
local wideWall = [
  'k......................k', 'k......................k', 'k......................k', 'k......................k',
  'k......................k', 'k......................k', 'k......................k',
];
{
  templates: [(import 'refusal-bays.libsonnet'), {
    id: 'test_house_beam_limit',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [23, 9, 7],
    palette: palette,
    layers: [
      ['kkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkk',
       'kkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkk'],
      narrowWall, narrowWall, narrowWall, narrowWall, narrowWall, narrowWall,
      ['k.....................k', 'ksssssssssssssssssssssk', 'k.....................k', 'ksssssssssssssssssssssk',
       'k.....................k', 'ksssssssssssssssssssssk', 'k.....................k'],
      ['ddddddddddddddddddddddd', 'ddddddddddddddddddddddd', 'ddddddddddddddddddddddd', 'ddddddddddddddddddddddd',
       'ddddddddddddddddddddddd', 'ddddddddddddddddddddddd', 'ddddddddddddddddddddddd'],
    ],
  }, {
    id: 'test_house_beam_over_limit',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [24, 9, 7],
    palette: palette,
    layers: [
      ['kkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkk',
       'kkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkkkkk'],
      wideWall, wideWall, wideWall, wideWall, wideWall, wideWall,
      ['k......................k', 'kssssssssssssssssssssssk', 'k......................k', 'kssssssssssssssssssssssk',
       'k......................k', 'kssssssssssssssssssssssk', 'k......................k'],
      ['dddddddddddddddddddddddd', 'dddddddddddddddddddddddd', 'dddddddddddddddddddddddd', 'dddddddddddddddddddddddd',
       'dddddddddddddddddddddddd', 'dddddddddddddddddddddddd', 'dddddddddddddddddddddddd'],
    ],
  }, {
    id: 'test_house_beam_build',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [9, 46, 9],
    access: { ground: 'floor', entrance: [1, 42, 4], front: 'w', storeys: [{ id: 'floor', floor: 42 }], stairs: [] },
    palette: palette,
    layers: std.repeat([buildLayer(buildPosts, true)], 42) +
      std.repeat([buildLayer(buildPosts, false)], 3) +
      [buildLayer(std.repeat(['.....'], 5), false)],
  }],
  layouts: [layout + {
    id: 'testHouseBeamLook',
    buildings: layout.buildings + [
      { template: 'test_house_beam_limit', position: [-14, 20.5, 14], rotation: 0 },
      { template: 'test_house_beam_over_limit', position: [1, 20.5, 14], rotation: 0 },
      { template: 'test_house_beam_build', position: [0, 20.5, 23], rotation: 0 },
      { template: 'test_house_beam_refusals', position: [-12, 20.5, 7], rotation: 0 },
    ],
    // Flat ground gives the reviewer a clear, supported view of both full-width bays.
    terrain: [], water: [], woodlands: [],
    player: { position: [-6.5, 21.5, 0.7], bearing: 270 },
    showroom: layout.showroom + { slots: [] },
  }],
}
