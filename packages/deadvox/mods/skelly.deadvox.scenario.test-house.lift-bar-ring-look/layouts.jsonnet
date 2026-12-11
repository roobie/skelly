local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local door = '.DD.';
{
  templates: [{
    id: 'test_house_lift_bar_ring_look',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [4, 5, 3],
    palette: {
      '.': 'air', f: 'plank_floor',
      D: { furniture: 'wood_door', facing: 's', fixed: true },
    },
    layers: [
      ['ffff', 'ffff', 'ffff'],
      ['....', door, '....'],
      ['....', door, '....'],
      ['....', door, '....'],
      ['....', door, '....'],
    ],
  }],
  layouts: [layout + {
    id: 'testHouseLiftBarRingLook',
    buildings: layout.buildings + [
      { template: 'test_house_lift_bar_ring_look', position: [-12, 20.5, 14], rotation: 0 },
    ],
    // On the door's front, the side a bar set from the spawn lies on.
    player: { position: [-10, 21, 17.5], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
  }],
}
