local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local air = '........';
{
  templates: [{
    id: 'test_house_bash_sounds',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [8, 4, 8],
    palette: { '.': 'air', p: 'plank_floor', r: { furniture: 'bash_sound_resisted' }, d: { furniture: 'bash_sound_damaged' }, w: 'plank_wall' },
    layers: [
      ['pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp'],
      [air, '.r..d...', '.wwwwww.', '.w....w.', '.w....w.', '.w....w.', '.w....w.', '.wwwwww.'],
      [air, '.r..d...', '.wwwwww.', '.w....w.', '.w....w.', '.w....w.', '.w....w.', '.wwwwww.'],
      [air, air, '.wwwwww.', '.w....w.', '.w....w.', '.w....w.', '.w....w.', '.wwwwww.'],
    ],
  }],
  layouts: [layout + {
    id: 'testHouseBashSoundsLook',
    buildings: layout.buildings + [{ template: 'test_house_bash_sounds', position: [-12, 20.5, 14], rotation: 0 }],
    actors: [{ type: 'shambler', position: [-10.25, 21, 16.25], chance: 1 }],
    player: { position: [-11.75, 21, 16.25], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
  }],
}
