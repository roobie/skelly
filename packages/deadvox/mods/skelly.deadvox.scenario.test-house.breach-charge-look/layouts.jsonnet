local base = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local air11 = '...........';
local air9 = '.........';
local air7 = '.......';
local wall = [air11, air11, air11, air11, air11, '...bbbbb...', '...bbbbb...', '...b...b...', '...b...b...', '...b...b...', '...bbbbb...'];
local mixed = [air11, air11, air11, '..tt.mm....', air11, air11, air11];
local post = [air7, air7, air7, '...t...', air7, air7, air7];
local casing = [air7, air7, '..kkk..', '..k.k..', '..kkk..', air7, air7];
local slot = [air7, air7, '..k.k..', '..k.k..', '..kkk..', air7, air7];
local lid = [air7, air7, '..kkk..', '..ktk..', '..kkk..', air7, air7];
local door = [air9, air9, air9, 'bbbDDbbbb', air9, air9, air9];
local crate = [air9, air9, air9, '...CC....', '...CC....', air9, air9];
local pad = [air9, air9, '..pppp...', '..pppp...', '..pppp...', '..pppp...', air9];
{
  templates: [
    {
      id: 'breach_look_masonry',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [11, 5, 11],
      palette: { '.': 'air', k: 'concrete', b: 'brick' },
      layers: [
        ['kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk'],
        wall, wall, wall, wall,
      ],
    },
    {
      id: 'breach_look_mixed',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [11, 5, 7],
      palette: { '.': 'air', k: 'concrete', t: 'plank_wall', m: 'brick' },
      layers: [
        ['kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk', 'kkkkkkkkkkk'],
        mixed, mixed, mixed, mixed,
      ],
    },
    {
      id: 'breach_look_post',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [7, 4, 7],
      palette: { '.': 'air', k: 'concrete', t: 'plank_wall' },
      layers: [
        ['kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk'],
        post, post, [air7, air7, air7, air7, air7, air7, air7],
      ],
    },
    {
      id: 'breach_look_blocked',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [7, 6, 7],
      palette: { '.': 'air', k: 'concrete', t: 'plank_wall' },
      layers: [
        ['kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk', 'kkkkkkk'],
        [air7, air7, '..kkk..', '..kkk..', '..kkk..', air7, air7],
        casing, casing, slot, lid,
      ],
    },
    {
      id: 'breach_look_door',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [9, 6, 7],
      palette: { '.': 'air', k: 'concrete', b: 'brick', D: { furniture: 'wood_door', facing: 'n' } },
      layers: [
        ['kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk'],
        door, door, door, door,
        [air9, air9, air9, 'bbbbbbbbb', air9, air9, air9],
      ],
    },
    {
      id: 'breach_look_crate',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [9, 5, 7],
      palette: { '.': 'air', k: 'concrete', p: 'plank_floor', C: { furniture: 'breach_charge_look_crate' } },
      layers: [
        ['kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk', 'kkkkkkkkk'],
        pad, crate, crate,
        [air9, air9, air9, air9, air9, air9, air9],
      ],
    },
  ],
  layouts: [base + {
    id: 'testHouseBreachChargeLook',
    terrain: [],
    water: [],
    woodlands: [],
    tracks: [],
    vehicles: [],
    bays: [],
    buildings: [
      { template: 'breach_look_masonry', position: [-24, 20.5, 14], rotation: 0 },
      { template: 'breach_look_mixed', position: [-18, 20.5, 14], rotation: 0 },
      { template: 'breach_look_post', position: [-12, 20.5, 14], rotation: 0 },
      { template: 'breach_look_blocked', position: [-8, 20.5, 14], rotation: 0 },
      { template: 'breach_look_post', position: [-4, 20.5, 14], rotation: 0 },
      { template: 'breach_look_door', position: [0, 20.5, 14], rotation: 0 },
      { template: 'breach_look_crate', position: [6, 20.5, 14], rotation: 0 },
    ],
    player: { position: [7.75, 21, 14.5], bearing: 180 },
    showroom: base.showroom + { slots: [] },
    actors: [{ type: 'shambler', position: [-21.25, 21, 18.25], chance: 1 }],
  }],
}
