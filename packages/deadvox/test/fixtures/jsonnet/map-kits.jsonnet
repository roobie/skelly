local palette = {
  '=': { role: 'support', material: 'floor' },
  '.': { role: 'opening', material: 'air' },
};
// An open pad with a solid floor: the shape every road fixture builds on, its air reserved for walking.
local pad(id, styleId) = {
  id: id, style: styleId, size: [4, 5, 4],
  lootContext: { usage: [], tier: 'Tier1' }, palette: palette,
  layers: [
    ['====', '====', '====', '===='],
    ['....', '....', '....', '....'],
    ['....', '....', '....', '....'],
    ['....', '....', '....', '....'],
    ['....', '....', '....', '....'],
  ],
  ownership: { layers: [
    ['SSSS', 'SSSS', 'SSSS', 'SSSS'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
  ] },
  anchors: {},
  ports: [],
};
// A compound whose road gate opens east.
local yardEast = pad('road_yard_e', 'fixture_style') + {
  ports: [{ id: 'gate', type: 'fixture_road', facing: 'e', at: [4, 1, 2], traversal: 'walk', aperture: [2, 4],
    clearance: { min: [2, 1, 1], size: [2, 4, 2] }, standing: [3, 1, 2] }],
};
// A compound whose road gate opens west.
local yardWest = pad('road_yard_w', 'fixture_style') + {
  ports: [{ id: 'gate', type: 'fixture_road', facing: 'w', at: [0, 1, 2], traversal: 'walk', aperture: [2, 4],
    clearance: { min: [0, 1, 1], size: [2, 4, 2] }, standing: [1, 1, 2] }],
};
// The corner transition: its route enters the west gate port and leaves the north outward port.
local bend = pad('road_bend', 'fixture_style') + {
  ports: [
    { id: 'gate', type: 'fixture_road', facing: 'w', at: [0, 1, 2], traversal: 'walk', aperture: [2, 4],
      clearance: { min: [0, 1, 1], size: [2, 4, 2] }, standing: [1, 1, 2] },
    { id: 'outward', type: 'fixture_road', facing: 'n', at: [2, 1, 0], traversal: 'walk', aperture: [2, 4],
      clearance: { min: [1, 1, 0], size: [2, 4, 2] }, standing: [2, 1, 1] },
  ],
  route: [[0, 1, 2], [2, 1, 2], [2, 1, 0]],
};
local room = {
  id: 'room_a', style: 'fixture_style', size: [4, 5, 4],
  lootContext: { usage: [], tier: 'Tier1' }, palette: palette,
  layers: [
    ['====', '====', '====', '===='],
    ['....', '....', '....', '....'],
    ['....', '....', '....', '....'],
    ['....', '....', '....', '....'],
    ['....', '....', '....', '....'],
  ],
  ownership: { layers: [
    ['SSSS', 'SSSS', 'SSSS', 'SSSS'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
    ['RRRR', 'RRRR', 'RRRR', 'RRRR'],
  ] },
  anchors: {},
  ports: [
    { id: 'west', type: 'corridor', facing: 'w', at: [0, 1, 2], traversal: 'walk', aperture: [2, 4],
      clearance: { min: [0, 1, 1], size: [2, 4, 2] }, standing: [1, 1, 2] },
    { id: 'east', type: 'corridor', facing: 'e', at: [4, 1, 2], traversal: 'walk', aperture: [2, 4],
      clearance: { min: [2, 1, 1], size: [2, 4, 2] }, standing: [3, 1, 2] },
  ],
};
{
  damageKinds: (import 'packages/mods/skelly.melee-classes/damage-kinds.json').damageKinds,
  blockMaterials: [{
    id: 'fixture_material', minimumStrength: 1, durability: 10, massKg: 1, span: 0.5, crumblesUnderLoad: false,
    resistance: { blunt: 0, cut: 0, pierce: 0, blast: 0, fragment: 0, breach: 0, crush: 0, acid: 0, heat: 0 },
    fallsTo: { block: 'fixture_floor' }, structural: true, breakable: false, rubble: [], rubbleClearTimeGameMinutes: 1,
    blowSounds: { noDamage: 'fixture_blow', damage: 'fixture_blow' },
    broken: { tint: '#555555', strength: 0.5 },
    cracks: { color: '#222222', opacity: 1, widthBlocks: 0.05, strands: 1, segments: 1, jitterRadians: 0, branchChance: 0, rootSpreadBlocks: 0, strandLengthBlocks: 0.5, branchSwingRadians: 0, branchStepFactor: 0.5, tipWidthFactor: 1, strandSpacingJitter: 0, branchSegmentShare: 0.5, steps: [] },
  }],
  sounds: [{
    id: 'fixture_blow', description: 'fixture blow', variants: ['assets/audio/fixture-blow.ogg'], gain: 1,
    pitchJitter: [1, 1], gainJitter: [1, 1], minIntervalSimSeconds: 0, category: 'world',
    noise: { enabled: true, radiusMetres: 10 },
  }],
  blocks: [
    { id: 'fixture_floor', material: 'fixture_material', name: 'Floor', color: '#808080', solid: true, drops: { default: 'fixture_blow' } },
    { id: 'fixture_other_floor', material: 'fixture_material', name: 'Other floor', color: '#808080', solid: true, drops: { default: 'fixture_blow' } },
  ],
  mapStyles: [
    { id: 'fixture_style', bindings: { floor: { role: 'support', block: 'fixture_floor' }, air: { role: 'opening', block: 'air' } } },
    { id: 'fixture_other', bindings: { floor: { role: 'support', block: 'fixture_other_floor' }, air: { role: 'opening', block: 'air' } } },
  ],
  roadProfiles: [
    { id: 'fixture_road', widthMetres: 1, surface: 'fixture_floor' },
    { id: 'fixture_other_road', widthMetres: 1, surface: 'fixture_other_floor' },
  ],
  mapPieces: [
    room,
    room + { id: 'room_b', style: 'fixture_other' },
    yardEast,
    yardWest,
    bend,
    {
      id: 'threshold', style: 'fixture_style', size: [2, 5, 4],
      lootContext: { usage: [], tier: 'Tier1' }, palette: palette,
      layers: [
        ['==', '==', '==', '=='],
        ['..', '..', '..', '..'],
        ['..', '..', '..', '..'],
        ['..', '..', '..', '..'],
        ['..', '..', '..', '..'],
      ],
      ownership: { layers: [
        ['SS', 'SS', 'SS', 'SS'],
        ['RR', 'RR', 'RR', 'RR'],
        ['RR', 'RR', 'RR', 'RR'],
        ['RR', 'RR', 'RR', 'RR'],
        ['RR', 'RR', 'RR', 'RR'],
      ] },
      anchors: {},
      ports: [
        { id: 'west', type: 'corridor', facing: 'w', at: [0, 1, 2], traversal: 'walk', aperture: [2, 4],
          clearance: { min: [0, 1, 1], size: [2, 4, 2] }, standing: [1, 1, 2] },
        { id: 'east', type: 'corridor', facing: 'e', at: [2, 1, 2], traversal: 'walk', aperture: [2, 4],
          clearance: { min: [0, 1, 1], size: [2, 4, 2] }, standing: [1, 1, 2] },
      ],
    },
  ],
  mapAssemblies: [
    {
      id: 'fixture_route', size: [10, 5, 4], lootContext: { usage: [], tier: 'Tier1' },
      slots: [
        { id: 'front', at: [0, 0, 0], size: [4, 5, 4], turn: 0, choices: [
          { ref: { kind: 'piece', id: 'room_a' }, weight: 1 },
          { ref: { kind: 'piece', id: 'room_b' }, weight: 1 },
        ] },
        { id: 'rear', at: [6, 0, 0], size: [4, 5, 4], turn: 0, choices: [{ ref: { kind: 'piece', id: 'room_a' }, weight: 1 }] },
      ],
      joins: [
        { id: 'threshold', a: { slot: 'front', port: 'east' }, b: { slot: 'rear', port: 'west' },
          seam: { piece: 'threshold', at: [4, 0, 0], turn: 0, a: 'west', b: 'east' } },
      ],
      anchors: { entry: { kind: 'standing', at: [1, 1, 2] }, objective: { kind: 'standing', at: [9, 1, 2] } },
      ports: [{ id: 'west', slot: 'front', port: 'west' }, { id: 'east', slot: 'rear', port: 'east' }],
    },
    {
      id: 'fixture_homestead', size: [4, 5, 4], lootContext: { usage: [], tier: 'Tier1' },
      slots: [{ id: 'body', at: [0, 0, 0], size: [4, 5, 4], turn: 0, choices: [{ ref: { kind: 'piece', id: 'road_yard_e' }, weight: 1 }] }],
      joins: [], anchors: {},
      ports: [{ id: 'gate', slot: 'body', port: 'gate' }],
      access: { ground: 'ground', entrance: [3, 1, 2], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
    },
    {
      id: 'fixture_barn', size: [4, 5, 4], lootContext: { usage: [], tier: 'Tier1' },
      slots: [{ id: 'body', at: [0, 0, 0], size: [4, 5, 4], turn: 0, choices: [{ ref: { kind: 'piece', id: 'road_yard_w' }, weight: 1 }] }],
      joins: [], anchors: {},
      ports: [{ id: 'gate', slot: 'body', port: 'gate' }],
    },
    {
      id: 'fixture_corner', size: [4, 5, 4], lootContext: { usage: [], tier: 'Tier1' },
      slots: [{ id: 'body', at: [0, 0, 0], size: [4, 5, 4], turn: 0, choices: [{ ref: { kind: 'piece', id: 'road_bend' }, weight: 1 }] }],
      joins: [], anchors: {},
      ports: [{ id: 'gate', slot: 'body', port: 'gate' }, { id: 'outward', slot: 'body', port: 'outward' }],
    },
  ],
  mapSites: [
    { id: 'fixture_site', assembly: 'fixture_route', origin: [0, 0, 0], turn: 0,
      routes: [{ from: 'entry', to: 'objective', traversal: 'walk', return: true }] },
  ],
}
