local waves = import 'waves.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local context = { usage: ['Residential'], tier: 'Tier1' };
// The bounds are centred on a paper-map sheet centre, see `packages/engine/src/core/paperMap.ts`, `paperMapBounds`;
// the home, the hub every other ask is placed from, stands at that centre.
local bounds = { x0: -244, z0: -244, x1: 756, z1: 756 };
local shelterAt = [(bounds.x0 + bounds.x1) / 2, (bounds.z0 + bounds.z1) / 2];
local house = import 'holdout-house.libsonnet';
// A start resource made to fail, see `packages/deadvox/docs/holdout.md`, "Site placement and the start". It waits by the
// plot's west side, nose to the plot's front; spot and facing are as the home stands unturned, its plot at the corner.
local worn4x4 = {
  blueprint: 'classic_4x4',
  placementKey: 'holdout.worn-4x4',
  at: [-3.5, 9],
  facing: 'e',
  wear: {
    engine: 0.85, gearbox: 0.8, radiator: 0.8, fuel_pump: 0.75, drive_belt: 0.8, battery: 0.7,
    front_axle: 0.7, rear_axle: 0.7, front_strut_near: 0.75, front_strut_far: 0.75,
    front_wheel_near: 0.7, front_wheel_far: 0.65, rear_wheel_near: 0.7, rear_wheel_far: 0.8,
  },
  liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 4000000 } },
};
local plant = import 'holdout-plant.libsonnet';
local home = import 'holdout-home.libsonnet';
local destinations = import 'holdout-destinations.libsonnet';
// A few small groups walk the land between destinations, so the open ground is not safe by default.
local roamers = ['roamers_%d' % index for index in std.range(1, 4)];
local stockpile = function(id, items) {
  id: id,
  lootContext: context,
  size: [10, 3, 10],
  palette: {
    '.': 'air',
    G: { ground: true },
    b: { furniture: 'board_stack', items: items.boards },
    s: { furniture: 'sheet_metal_stack', items: items.sheets },
    c: { furniture: 'crate', loot: 'building_materials' },
  },
  layers: [
    ['GGGGGGGGGG' for _ in std.range(1, 10)],
    [
      '..........', '.bb..sss..', '.bb..sss..', '.bb..sss..', '.bb.......',
      '..........', '.cc.......', '.cc.......', '..........', '..........',
    ],
    [
      '..........', '..........', '..........', '..........', '..........',
      '..........', '.cc.......', '.cc.......', '..........', '..........',
    ],
  ],
};
local starterStockpile = stockpile('holdout_starter_stockpile', {
  boards: [{ item: 'wooden_plank', count: 24 }],
  sheets: [{ item: 'sheet_metal', count: 12 }],
});
local boardStockpile = stockpile('holdout_board_stockpile', {
  boards: [{ item: 'wooden_plank', count: 32 }],
  sheets: [{ item: 'sheet_metal_small', count: 20 }],
});
local sheetStockpile = stockpile('holdout_sheet_stockpile', {
  boards: [{ item: 'wooden_plank', count: 20 }],
  sheets: [{ item: 'sheet_metal', count: 20 }],
});
{
  waveDay: 24 * 3,
  debugWaveDay: 0.1,
  shelter: house,
  home: home,
  stockpiles: [starterStockpile, boardStockpile, sheetStockpile],
  plant: plant,
  destinations: destinations,
  scenario(afterGameHours):: {
    id: 'holdout',
    kind: 'composedSite',
    outbreakAgeGameHours: 24 * 120,
    decalLimit: 48,
    body: 'player',
    compression: 'player',
    bounds: bounds,
    ground: 21,
    lootContext: context,
    settlementKind: 'rural',
    woodlands: [
      { polygon: [[-480, -450], [-80, -440], [40, -220], [-90, 80], [-440, 180]], profile: 'woodland' },
      { polygon: [[160, -360], [470, -420], [480, 320], [240, 400], [100, 120]], profile: 'woodland' },
      { polygon: [[-340, -260], [-40, -260], [-40, -40], [-340, -40]], profile: 'meadow' },
      { polygon: [[200, 40], [400, 40], [400, 220], [200, 220]], profile: 'meadow' },
    ],
    // Rolling hills cut by a valley or two, with a ridge line or two, ponds and a small lake in the hollows; see
    // `packages/deadvox/docs/holdout.md`, "Relief".
    relief: {
      // Well under a block a column with the ground's noise added, so every open slope is a walk.
      maxGrade: 0.45,
      // Edge anchors stand on the bounds' rim, so the band keeps their arrivals on calm ground.
      edgeMetres: 40,
      aroundFixedMetres: 30,
      attempts: 64,
      forms: [
        { kind: 'ridge', count: [1, 2], lengthMetres: [350, 600], widthMetres: [80, 110], bendMetres: 80, riseMetres: [8, 12] },
        { kind: 'valley', count: [1, 2], lengthMetres: [450, 750], widthMetres: [60, 90], bendMetres: 120, depthMetres: [4, 7] },
        { kind: 'hill', count: [4, 7], radiusMetres: [60, 120], aspect: [1, 1.6], riseMetres: [4, 9] },
      ],
      water: [
        { count: [2, 3], radiusMetres: [28, 36], aspect: [1, 1.4], depthMetres: [4, 5], leastDepthMetres: 0.5, freeboardMetres: 0.25, shoreMetres: 3 },
        { count: [1, 1], radiusMetres: [50, 65], aspect: [1, 1.5], depthMetres: [5, 6.5], leastDepthMetres: 1, freeboardMetres: 0.25, shoreMetres: 4 },
      ],
    },
    start: { ask: 'shelter' },
    placement: { apronMetres: 2, attempts: 1000 },
    asks: [
      // The shelter ask places the whole home compound, the plant with it.
      { kind: 'place', id: 'shelter', template: home.id, at: shelterAt, vehicles: [worn4x4] },
      {
        kind: 'place', id: 'starter_stockpile', template: starterStockpile.id, supplies: ['building_materials'],
        distance: { from: 'shelter', curve: [[0, 8], [80, 8], [180, 1], [260, 0]] },
      },
      {
        kind: 'place', id: 'board_stockpile', template: boardStockpile.id, supplies: ['building_materials'],
        distance: { from: 'shelter', curve: [[0, 1], [100, 3], [300, 2], [450, 0]] },
      },
      {
        kind: 'place', id: 'sheet_stockpile', template: sheetStockpile.id, supplies: ['building_materials'],
        distance: { from: 'shelter', curve: [[0, 1], [100, 3], [300, 2], [450, 0]] },
      },
      {
        kind: 'place', id: 'plant_stores', template: plant.stores.id, supplies: ['plant_spares'],
        distance: { from: 'shelter', curve: [[0, 0], [20, 2], [80, 2], [150, 0]] },
      },
      destinations.fill,
    ],
    guarantee: { building_materials: 3, plant_spares: 1 },
    population: {
      authoredMarkers: true,
      roaming: [{ id: id, at: id, members: [3, 6] } for id in roamers],
    },
    anchors: [
      { id: id, kind: 'open', minDistance: 200, clearOf: ['woodland', 'building'], spawnMarginMetres: 2, woodlandDensityFloor: 0.1 }
      for id in roamers
    ] + [
      { id: 'north_road', kind: 'edge', minDistance: 100, clearOf: ['woodland', 'building'], spawnMarginMetres: 2, woodlandDensityFloor: 0.1 },
      { id: 'far_edge', kind: 'edge', minDistance: 250, clearOf: ['woodland', 'building'], spawnMarginMetres: 2, woodlandDensityFloor: 0.1 },
    ],
    hordeCountBudget: 64,
    eventRules: waves.rules(['north_road', 'far_edge'], first=afterGameHours, gap=24 * 5, count=50, escalation=[
      { actor: 'shambler', count: 8 },
      { actor: 'shambler', count: 12 },
      { actor: 'shambler', count: 16 },
    ]),
  },
  // A plant hand: enough mechanics to know the spares and fit any part the plant can fail on.
  start: kit.common + {
    id: 'holdout',
    site: 'holdout',
    skills: { mechanics: 1 },
    kit+: [
      { id: 'compass', item: 'compass', destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
      // The sheet holding the start: the sheet whose centre the shelter stands on, see `packages/engine/src/core/paperMap.ts`, `paperMapAt`.
      { id: 'regional_map', item: 'regional_map', destination: { kind: 'pocket', parent: 'jeans', pocket: 1 }, paperMap: { x: 0, z: 0 } },
    ],
  },
}
