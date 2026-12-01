local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local player = (import 'packages/mods/skelly.body/player.jsonnet').player[0];
local hatch = std.filter(function(row) row.id == 'roof_hatch', (import 'packages/mods/skelly.structures/structures-furniture.jsonnet').furniture)[0];
{
  player: [player + { stanceChange+: {
    crouching+: { standing: 4 }, prone+: { crouching: 4 },
  } }],
  furniture: [hatch + { id: 'stance_look_hatch', door+: { handlingSimSeconds: 0.02 } }],
  templates: [{
    id: 'test_house_stance_look',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [12, 6, 12],
    palette: {
      '.': 'air', f: 'plank_floor', b: 'brick',
      H: { furniture: 'stance_look_hatch', facing: 'n', fixed: true },
    },
    layers: [
      ['ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff', 'ffffffffffff'],
      ['.....bb.....', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............'],
      ['.....bb.....', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............'],
      ['.....bb.....', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............'],
      ['............', '............', 'bbbb........', 'bbbb....HH..', 'bbbb....HH..', 'bbbb....HH..', '............', '............', '............', '............', '............', '............'],
      ['............', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............', '............'],
    ],
  }],
  layouts: [layout + {
    id: 'testHouseStanceLook',
    buildings: layout.buildings + [{ template: 'test_house_stance_look', position: [-12, 20.5, 14], rotation: 0 }],
    player: { position: [-9.25, 21, 18.75], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
  }],
}
