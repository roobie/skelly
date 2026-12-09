local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// Three placements, so three grids: the pad with the running plant, a shed a few metres off with no source, and a far
// shed whose gap from either is beyond the cable's length. Building positions are in metres.
local shed(id) = {
  id: id, size: [6, 4, 6],
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  // Loose, so lifting a cable's far end can be checked.
  palette: { '.': 'air', '=': 'concrete', L: { furniture: 'electric_lamp' } },
  layers: [
    ['======', '======', '======', '======', '======', '======'],
    ['......', '......', '..L...', '......', '......', '......'],
    ['......', '......', '..L...', '......', '......', '......'],
    ['......', '......', '..L...', '......', '......', '......'],
  ],
};
{
  templates: [{
    id: 'power_cable_pad', size: [16, 5, 6],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    palette: {
      '.': 'air', '=': 'concrete',
      T: { furniture: 'turbo_generator', fixed: true },
      L: { furniture: 'electric_lamp', fixed: true },
      // Loose, so the player can move it.
      R: { furniture: 'electric_lamp' },
    },
    layers: [
      ['================', '================', '================', '================', '================', '================'],
      ['................', '.TTTT......L.R..', '.TTTT...........', '................', '................', '................'],
      ['................', '.TTTT......L.R..', '.TTTT...........', '................', '................', '................'],
      ['................', '.TTTT......L.R..', '.TTTT...........', '................', '................', '................'],
      ['................', '................', '................', '................', '................', '................'],
    ],
  }, shed('power_cable_shed'), shed('power_cable_far_shed')],
  layouts: [{
    id: 'power_cable_look',
    bounds: { x0: -16, z0: -16, x1: 64, z1: 24 }, ground: 21,
    terrain: [], woodlands: [], tracks: [], actors: [], hordes: [],
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    buildings: [
      { template: 'power_cable_pad', position: [0, 21, 0], rotation: 0 },
      { template: 'power_cable_shed', position: [12, 21, 0], rotation: 0 },
      { template: 'power_cable_far_shed', position: [48, 21, 0], rotation: 0 },
    ],
    player: { position: [4, 21.5, -1], bearing: 180 },
    attemptPolicy: (import 'tools/jsonnet/lib/attempt-policy.libsonnet').persistent,
  }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'power_cable_look', site: 'power_cable_look',
    startTimeGameTimeOfDay: kit.day.midnightGameTimeOfDay,
    recipes+: ['build_floodlight'],
    // Inputs for two floodlights and a wrench lie on the pad's open floor, so a build there joins the pad's grid.
    local floor = [8, 43, 4],
    local filler = [12, 43, 4],
    local recipe = std.filter(
      function(r) r.id == 'build_floodlight',
      (import 'packages/mods/skelly.electric-power/electric-power-items.jsonnet').recipes,
    )[0],
    kit: kit.fixture.kit + [
      { id: 'cable', item: 'power_cable', destination: { kind: 'hand', role: 'dominant' } },
      { id: 'wrench', item: 'wrench', destination: { kind: 'pile', pos: floor } },
      // Enough to leave no room for the cable on the player: a plank in each hand, and a sheet in the hoodie's front
      // pocket, the only pocket the cable fits.
      { id: 'filler_plank_a', item: 'wooden_plank', destination: { kind: 'pile', pos: filler } },
      { id: 'filler_plank_b', item: 'wooden_plank', destination: { kind: 'pile', pos: filler } },
      { id: 'filler_sheet', item: 'sheet_metal_small', destination: { kind: 'pile', pos: filler } },
    ] + [
      { id: 'floodlight_' + options[0].item, item: options[0].item, count: 2 * options[0].count,
        destination: { kind: 'pile', pos: floor } }
      for options in recipe.components
    ],
  }],
}
