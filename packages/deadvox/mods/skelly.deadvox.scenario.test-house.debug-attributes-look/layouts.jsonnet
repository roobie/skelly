local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local table = '.TTTT.';
// A shipped table heavier than an average mover lifts whole, in reach of the spawn.
{
  templates: [{
    id: 'test_house_debug_attributes_look',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [6, 3, 4],
    palette: { '.': 'air', f: 'plank_floor', T: { furniture: 'range_table' } },
    layers: [
      ['ffffff', 'ffffff', 'ffffff', 'ffffff'],
      ['......', table, table, '......'],
      ['......', table, table, '......'],
    ],
  }],
  layouts: [layout + {
    id: 'testHouseDebugAttributesLook',
    buildings: layout.buildings + [
      { template: 'test_house_debug_attributes_look', position: [-12, 20.5, 14], rotation: 0 },
    ],
    player: { position: [-9.5, 21, 18], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
  }],
}
