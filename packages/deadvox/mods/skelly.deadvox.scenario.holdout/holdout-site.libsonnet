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
    front_axle: 0.7, rear_axle: 0.7,
    front_wheel_near: 0.7, front_wheel_far: 0.65, rear_wheel_near: 0.7, rear_wheel_far: 0.8,
  },
  liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 4000000 } },
};
local plant = import 'holdout-plant.libsonnet';
local home = import 'holdout-home.libsonnet';
local destinations = import 'holdout-destinations.libsonnet';
local perimeter = import 'holdout-perimeter.libsonnet';
local militaryComplex = import 'holdout-military-complex.libsonnet';
local researchCampus = import 'holdout-research-campus.libsonnet';
local industrialEstate = import 'holdout-industrial-estate.libsonnet';
local farmstead = import 'holdout-farmstead.libsonnet';
local roads = import 'holdout-roads.libsonnet';
// A few small groups walk the land between destinations, so the open ground is not safe by default.
local roamers = ['roamers_%d' % index for index in std.range(1, 4)];
// A plant hand: enough mechanics to know the spares and fit any part the plant can fail on.
local start = kit.common + {
  id: 'holdout',
  site: 'holdout',
  skills: { mechanics: 1 },
  kit+: [
    { id: 'compass', item: 'compass', destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
    // The sheet holding the start: the sheet whose centre the shelter stands on, see `packages/engine/src/core/paperMap.ts`, `paperMapAt`.
    { id: 'regional_map', item: 'regional_map', destination: { kind: 'pocket', parent: 'jeans', pocket: 1 }, paperMap: { x: 0, z: 0 } },
  ],
};
local waves = (import 'holdout-waves.libsonnet')(start.startTimeGameTimeOfDay);
{
  waves: waves.normal,
  debugWaves: waves.debug,
  shelter: house,
  home: home,
  plant: plant,
  destinations: destinations,
  perimeter: perimeter,
  militaryComplex: militaryComplex,
  researchCampus: researchCampus,
  roads: roads,
  // A null director leaves the site with no waves, for looks that must not be cut short.
  scenario(director):: {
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
    // Land cover follows the relief below, so it differs per seed; see `packages/deadvox/docs/holdout.md`, "Land cover".
    // The bands are sized to the relief's rises, cuts and grades. The calm ground round the home and along the edge
    // lies flat at the site's ground, so it falls to the last rule: open land.
    cover: {
      slopeStepMetres: 4,
      breakup: { wavelengthMetres: 60, heightMetres: 1.5, slope: 0.02, waterMetres: 4 },
      rules: [
        { id: 'shore', when: { waterMetres: { below: 12 } }, classes: ['wetland'] },
        { id: 'crests', when: { heightMetres: { atLeast: 9 } }, classes: ['rock'] },
        { id: 'cliffs', when: { slope: { atLeast: 0.2 } }, classes: ['rock'] },
        { id: 'upland', when: { heightMetres: { atLeast: 4 }, slope: { atLeast: 0.1 } }, classes: ['forest'] },
        { id: 'shoulders', when: { heightMetres: { atLeast: 4 } }, classes: ['scrub', 'heath'], splitWavelengthMetres: 70 },
        { id: 'slopes', when: { slope: { atLeast: 0.04 } }, classes: ['mixed_woodland'] },
        { id: 'floors', classes: ['pasture', 'fallow'], splitWavelengthMetres: 90 },
      ],
    },
    // Rolling hills cut by a valley or two, with a ridge line or two, ponds and a small lake in the hollows; see
    // `packages/deadvox/docs/holdout.md`, "Relief". A look that shrinks these bounds hides it, since its landforms are
    // sized to this land.
    relief: {
      // With the ground's noise added, open slopes stay well under a block a column; a lot checks its own blend.
      maxGrade: 0.45,
      // Edge anchors stand on the bounds' rim, so the band keeps their arrivals on calm ground.
      edgeMetres: 40,
      // The plant stores hold no calm ground of their own, so this reaches past the near edge of their band from the
      // shelter: some of their tries always fall on level land.
      aroundFixedMetres: 30,
      attempts: 64,
      forms: [
        { kind: 'ridge', id: 'ridges', count: [1, 2], lengthMetres: [350, 600], widthMetres: [80, 110], bendMetres: 80, riseMetres: [8, 12] },
        { kind: 'valley', id: 'valleys', count: [1, 2], lengthMetres: [450, 750], widthMetres: [60, 90], bendMetres: 120, depthMetres: [4, 7] },
        { kind: 'hill', id: 'hills', count: [4, 7], radiusMetres: [60, 120], aspect: [1, 1.6], riseMetres: [4, 9] },
      ],
      water: [
        { id: 'ponds', count: [2, 3], radiusMetres: [28, 36], aspect: [1, 1.4], depthMetres: [4, 5], leastDepthMetres: 0.5, freeboardMetres: 0.25, shoreMetres: 3 },
        { id: 'lake', count: [1, 1], radiusMetres: [50, 65], aspect: [1, 1.5], depthMetres: [5, 6.5], leastDepthMetres: 1, freeboardMetres: 0.25, shoreMetres: 4 },
      ],
    },
    start: { ask: 'shelter' },
    placement: { apronMetres: 2, attempts: 1000 },
    asks: [
      // The shelter ask places the whole home compound, the plant with it.
      { kind: 'place', id: 'shelter', template: home.id, at: shelterAt, vehicles: [worn4x4] },
      {
        kind: 'place', id: 'plant_stores', template: plant.stores.id,
        distance: { from: 'shelter', curve: [[0, 0], [20, 2], [80, 2], [150, 0]] },
      },
      // The large sites take their whole cells before the fill draws the rest, in the order asked, and lean to the far
      // cells as the great prizes in them do; see `packages/deadvox/docs/holdout.md`, "Large sites".
      militaryComplex.ask(destinations.beyond(250, 350), destinations.cellMetres),
      researchCampus.ask(destinations.beyond(250, 350), destinations.cellMetres),
      industrialEstate.ask(
        destinations.beyond(250, 350), destinations.cellMetres, destinations.yardOf('holdout_high_value')
      ),
      farmstead.ask(destinations.beyond(250, 350), destinations.cellMetres, destinations.yardOf('rural_plots')),
      // A road to a compound the seed left out reaches nothing.
      roads.main('shelter', ['military_complex', 'research_campus', 'industrial_estate', 'farmstead']),
      destinations.fill,
      roads.tracks(destinations.fill.id),
    ],
    guarantee: {},
    population: {
      authoredMarkers: true,
      roaming: [{ id: id, at: id, members: [3, 6] } for id in roamers],
    },
    anchors: [
      // One arrival where the paved road leaves by each end, so some waves come in by the road. They resolve first, on
      // the road itself, so the side anchors' wide margins keep off them.
      { id: exit[0], kind: 'exit', road: 'paved', end: exit[1], minDistance: 100, clearOf: [], spawnMarginMetres: 4, woodlandDensityFloor: 0.1 }
      for exit in [['road_in', 0], ['road_out', 1]]
    ] + [
      { id: id, kind: 'open', minDistance: 200, clearOf: ['woodland', 'building'], spawnMarginMetres: 2, woodlandDensityFloor: 0.1 }
      for id in roamers
    ] + [
      // One arrival per side. The wide margin keeps two neighbouring sides' anchors from resolving together by a shared
      // corner, so a draw among them picks between distinct approaches.
      { id: edge[0], kind: 'edge', side: edge[1], minDistance: 100, clearOf: ['woodland', 'building'], spawnMarginMetres: 40, woodlandDensityFloor: 0.1 }
      for edge in [['north_side', 'n'], ['east_side', 'e'], ['south_side', 's'], ['west_side', 'w']]
    ],
    hordeCountBudget: 64,
    [if director != null then 'waves']: director,
  },
  start: start,
}
