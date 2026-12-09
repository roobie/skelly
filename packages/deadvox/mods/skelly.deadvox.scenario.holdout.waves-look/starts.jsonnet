local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local context = { usage: ['Residential'], tier: 'Tier1' };
{
  templates: [{
    // The start ask needs an entrance, and a storey needs headroom for a standing body above the dirt.
    id: 'wave_look_pad', size: [4, 6, 4], lootContext: context,
    palette: { '=': 'dirt', '.': 'air' },
    layers: [['====', '====', '====', '====']] + [['....', '....', '....', '....'] for y in std.range(1, 5)],
    access: { ground: 'ground', entrance: [2, 1, 2], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
  }],
  scenarios: [{
    id: 'holdout_waves_look', kind: 'composedSite', outbreakAgeGameHours: 24,
    decalLimit: 48, body: 'player', compression: 'player',
    bounds: { x0: -24, z0: -24, x1: 24, z1: 24 }, ground: 21,
    lootContext: context, settlementKind: 'rural',
    woodlands: [],
    start: { ask: 'pad' }, placement: { apronMetres: 2, attempts: 100 },
    asks: [{ kind: 'place', id: 'pad', template: 'wave_look_pad', at: [0, 0] }],
    guarantee: {}, population: { authoredMarkers: false, roaming: [] }, hordeCountBudget: 8,
    anchors: [
      { id: edge[0], kind: 'edge', side: edge[1], minDistance: 12, clearOf: ['building'], spawnMarginMetres: 10, woodlandDensityFloor: 0.1 }
      for edge in [['north_side', 'n'], ['east_side', 'e'], ['south_side', 's'], ['west_side', 'w']]
    ],
    // The pad has no road, so its waves arrive by the sides alone.
    waves: site.lookWaves + { edges: ['north_side', 'east_side', 'south_side', 'west_side'] },
  }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_waves_look', site: 'holdout_waves_look',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'shotgun', item: 'pump_shotgun', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'buckshot', item: 'shell_12_gauge_00_buck', count: 40, destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
    ],
  }],
}
