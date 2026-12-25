local content = import 'gauntlet.jsonnet';
local layout = import 'gauntlet-layout.libsonnet';
local lab = import 'gauntlet-lab.libsonnet';
local yard = import 'gauntlet-lab-yard.libsonnet';
local service = std.filter(function(t) t.id == 'gauntlet_service', content.mapAssemblies)[0];
local ground = lab.ground;
local hatch = lab.entry.hatch;
local ladder = lab.entry.ladder;
local sewer = import 'gauntlet-sewer.libsonnet';
local street = 12;
local pad = 2;
local block = std.max(service.size[0], service.size[2]) + 24;
local serviceCell = [-1, -1];
local serviceAt = [serviceCell[axis] * (street + block) + street + pad for axis in [0, 1]];
local intake = lab.anchors.storeys[0].standing[1];
local threshold = [lab.port.x + lab.port.width / 2, intake, lab.depth - 1];
{
  scenarios: [{
    id: 'gauntlet', kind: 'assembledCity',
    attemptPolicy: (import 'tools/jsonnet/lib/attempt-policy.libsonnet').run,
    outbreakAgeGameHours: 24 * 120,
    decalLimit: 48,
    body: 'player', compression: 'player',
    serviceTemplate: service.id,
    composition: {
      fixedLoot: [{
        at: [lab.surfaceOffset + 9, ground + 1, lab.surfaceOffset + 18],
        items: [{ item: 'flashlight', placement: 'surface', key: true }],
      }, {
        at: [lab.surfaceOffset + 15, ground + 1, lab.surfaceOffset + 14],
        items: [{ item: 'gauntlet_maintenance_memo', placement: 'surface' }],
      }] + lab.fixedLoot,
      leads: [
        { template: 'gauntlet_public_memo', lot: 'hq', at: [26, 0, 13], standing: [25, 1, 14], fixedLoot: [{ at: [0, 1, 0], items: [{ item: 'gauntlet_public_memo', placement: 'surface' }] }] },
        { template: 'gauntlet_public_directions', lot: 'police', at: [23, 0, 17], standing: [25, 1, 20], fixedLoot: [{ at: [0, 1, 0], items: [{ item: 'gauntlet_public_directions', placement: 'surface' }] }] },
      ],
      // The military reward is deliberately placed here, rather than linked to the substation.
      events: [{ template: 'gauntlet_special_ops_event', lot: 'substation', at: [16, 0, 15], fixedLoot: [{ at: [1, 1, 1], lootTier: 'Tier3', items: [{ item: 'rifle_assault', placement: 'surface', condition: 0.7, key: true }, { item: 'magazine_stanag_30', condition: 0.7 }, { item: 'cartridge_box_5_d_56x45' }, { item: 'night_vision_goggles', condition: 0.7 }] }] }],
      // The police station's locked armoury rack, and a stab vest in its evidence locker (provisional, BR to tune).
      stops: [
        { lot: 'police', fixedLoot: [
          { at: [18, 1, 5], items: [{ item: 'pump_shotgun', condition: 0.7, key: true }] },
          { at: [22, 1, 13], items: [{ item: 'stab_vest', condition: 0.7 }] },
        ] },
        { lot: 'hq', fixedLoot: [{ at: [7, 1, 33], items: [{ item: 'rifle_ak', condition: 0.7, key: true }, { item: 'magazine_akm_30', condition: 0.7 }, { item: 'cartridge_box_7_d_62x39' }] }] },
      ],
      landmarks: ['gauntlet_water_tank', 'gauntlet_loading_frame'],
      landmarkPositions: [[-16, 0, -82], [-34, 0, -24]],
      incidentalTemplates: ['gauntlet_incidental_bollard', 'gauntlet_incidental_cabinet', 'gauntlet_incidental_riser'],
      objective: lab.anchors.objective,
      // The objective's standing face is authored with the level that places it, not derived from a console orientation.
      objectiveFace: lab.anchors.objectiveFace,
      retreat: [lab.surfaceOffset + 12, ground + 1, lab.surfaceOffset + 8],
      resources: [
        { at: [lab.surfaceOffset + 9, ground + 1, lab.surfaceOffset + 18], standing: [lab.surfaceOffset + 11, ground + 1, lab.surfaceOffset + 21] },
        // The armoury rack, proved through the roof officer's key alone; the cellar torch is no part of it.
        {
          lot: 'police', at: [18, 1, 5], standing: [18, 1, 7.5],
          key: { at: [21, 8, 32], standing: [20.5, 8, 32], climbs: [{ ladder: [11, 1, 31], upper: [12.5, 8, 32], lower: [10.5, 1, 32] }] },
        },
      ],
      storeys: lab.anchors.storeys,
      descents: lab.anchors.descents,
      stairs: lab.anchors.stairs,
      seals: lab.anchors.seals,
    },
    portal: {
      hatch: hatch, ladder: ladder,
      upper: [hatch[0] + 4, ground + 1, hatch[2] + 1],
      lower: [hatch[0], ladder[1], hatch[2] + 1],
    },
    population: {
      settlementPressure: true, authoredMarkers: true,
      groupSize: 7, hordes: 1, roadsideOffset: 3, extraStragglers: 2,
      hordeAreas: [{ x0: 14, z0: -94, x1: 72, z1: -52 }],
    },
    city: {
      settlementKind: 'city',
      blocksX: 2, blocksZ: 2,
      bounds: layout.bounds, lots: layout.lots, paving: layout.paving, fillRows: false,
      // The sewer runs from the HQ yard to the lab's south wall, its guard room's doorway in line with the port.
      underground: [{
        id: 'hq_sewer', assembly: 'gauntlet_sewer',
        position: [serviceAt[0] + lab.port.x - sewer.door.x0, serviceAt[1] + lab.depth], turn: 0,
        mouths: [sewer.mouth],
        ports: [{ id: 'lab_south', outside: sewer.outside, threshold: threshold, inside: [threshold[0], intake, threshold[2] - 3] }],
      }],
      service: { cell: serviceCell, turn: 0, routes: yard.routes },
      street: street,
      blockX: block,
      blockZ: block,
      pad: pad, gap: 1, blend: 24,
      flatSurroundings: true,
      rows: 4,
      perimeter: {
        block: 'concrete', height: 12, thickness: 2,
        wire: { block: 'chain_link', height: 2 },
        lining: { assembly: 'gauntlet_perimeter_lining', pitch: 48 },
        gate: { assembly: 'gauntlet_perimeter_gate' },
      },
      streetProps: ['gauntlet_street_cars'],
      pool: 'gauntlet_city',
    },
  }],
  mapPools: [{
    id: 'gauntlet_city',
    choices: [
      { ref: { kind: 'assembly', id: row.id, style: style.id }, weight: row.weight * style.share }
      for row in [
        { id: 'gauntlet_city_1', weight: 36 },
        { id: 'gauntlet_city_1_cellar', weight: 12 },
        // A third of the two- and three-storey houses stand over a cellar, so the storey mix holds.
        { id: 'gauntlet_city_2', weight: 20 },
        { id: 'gauntlet_city_2_cellar', weight: 10 },
        { id: 'gauntlet_city_3', weight: 12 },
        { id: 'gauntlet_city_3_cellar', weight: 6 },
      ]
      for style in [{ id: 'brick_townhouse', share: 0.75 }, { id: 'concrete_townhouse', share: 0.25 }]
    ] + [
      { ref: { kind: 'assembly', id: 'gauntlet_city_villa', style: style }, weight: 4 }
      for style in ['villa_brick', 'villa_rendered']
    ] + [
      { ref: { kind: 'assembly', id: 'gauntlet_food_store' }, weight: 6, atMost: 3 },
      { ref: { kind: 'assembly', id: 'gauntlet_hardware_store' }, weight: 4, atMost: 2 },
      { ref: { kind: 'assembly', id: 'gauntlet_gun_store' }, weight: 1, atLeast: 1, atMost: 1 },
      { ref: { kind: 'assembly', id: 'gauntlet_city_cellar_secret', style: 'brick_townhouse' }, weight: 1, atLeast: 1, atMost: 1 },
    ],
  }],
}
