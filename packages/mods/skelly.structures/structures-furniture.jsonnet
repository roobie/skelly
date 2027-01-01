local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local detail = import 'tools/jsonnet/lib/door-detail.libsonnet';
local forcing = import 'tools/jsonnet/lib/door-forcing.libsonnet';
local resistance = (import 'tools/jsonnet/lib/damage-resistance.libsonnet').resistance;
local woodDoor = {
  id: 'wood_door',
  name: 'Burglary-safe wooden door',
  size: [2, 4, 1],
  color: '#7a5534',
  material: 'wood',
  breach: { minimumStrength: 4.5, durability: 150 },
  door: {
    handlingSimSeconds: 0.6,
    methods: {
      pry: forcing {
        quality: 'prying', level: 3,
        timeSimSeconds: 15, fastestTimeSimSeconds: 7.5,
        strikeIntervalSimSeconds: 0.5, strikeSound: 'lock_pry',
      },
      hammer: forcing {
        quality: 'hammering', level: 3,
        timeSimSeconds: 4, fastestTimeSimSeconds: 2.5,
        strikeIntervalSimSeconds: 0.8, strikeSound: 'lock_hammer',
      },
    },
    detail: detail.panelled,
  },
};
local flimsyPry = woodDoor.door.methods.pry + {
  level: 1, timeSimSeconds: 6, fastestTimeSimSeconds: 3,
};
local flimsyToWoodPryRatio = flimsyPry.timeSimSeconds / woodDoor.door.methods.pry.timeSimSeconds;
// A whole piece taken apart recovers a skill-rolled share of its wood and nails; a take-apart yield is
// skill-rolled only, so no tool changes it (`packages/deadvox/docs/crafting.md`, "Work and progression").
local recovered = [0.5, 0.6, 0.7, 0.8, 0.9, 1];
local takeApart(minutes, offcuts, nails) = {
  takeApart: {
    yield: {
      timeGameMinutes: minutes,
      skill: 'crafting',
      yields: [
        { item: 'wood_offcut', count: offcuts, fractions: recovered, rounding: 'floor' },
        { item: 'nails', count: nails, fractions: recovered, rounding: 'floor' },
      ],
    },
  },
};
local takeApartPlanks(minutes, planks, nails, extra=[]) = {
  takeApart: {
    yield: {
      timeGameMinutes: minutes,
      skill: 'crafting',
      qualities: { hammering: 1 },
      yields: [
        { item: 'wooden_plank', count: planks, fractions: recovered, rounding: 'floor' },
        { item: 'nails', count: nails, fractions: recovered, rounding: 'floor' },
      ] + extra,
    },
  },
};
local rail = function(x) { position: [x, 0, 0.55], size: [0.12, 1, 0.12] };
local rung = function(y) { position: [0.1, y, 0.6], size: [1.8, 0.08, 0.08] };
local crate = {
  id: 'crate',
  name: 'Crate',
  size: [2, 2, 2],
  color: '#9a7b4f',
  serves: ['storage'],
  wear: { from: 0.1, to: 0.6 },
  shape: [
    { position: [0.1, 0.05, 0.1], size: [1.8, 1.79, 1.8] },
    { position: [0, 0, 0], size: [0.2, 1.84, 0.2] },
    { position: [1.8, 0, 0], size: [0.2, 1.84, 0.2] },
    { position: [0, 0, 1.8], size: [0.2, 1.84, 0.2] },
    { position: [1.8, 0, 1.8], size: [0.2, 1.84, 0.2] },
    { position: [0.2, 0.1, 0], size: [1.6, 0.5, 0.1] },
    { position: [0.2, 0.72, 0], size: [1.6, 0.5, 0.1] },
    { position: [0.2, 1.34, 0], size: [1.6, 0.5, 0.1] },
    { position: [0.2, 0.1, 1.9], size: [1.6, 0.5, 0.1] },
    { position: [0.2, 0.72, 1.9], size: [1.6, 0.5, 0.1] },
    { position: [0.2, 1.34, 1.9], size: [1.6, 0.5, 0.1] },
    { position: [0, 0.1, 0.2], size: [0.1, 0.5, 1.6] },
    { position: [0, 0.72, 0.2], size: [0.1, 0.5, 1.6] },
    { position: [0, 1.34, 0.2], size: [0.1, 0.5, 1.6] },
    { position: [1.9, 0.1, 0.2], size: [0.1, 0.5, 1.6] },
    { position: [1.9, 0.72, 0.2], size: [0.1, 0.5, 1.6] },
    { position: [1.9, 1.34, 0.2], size: [0.1, 0.5, 1.6] },
    { position: [0, 1.84, 0], size: [2, 0.16, 2] },
  ],
  container: { pockets: [{ grid: [10, 10], handlingSimSeconds: 1.2 }] },
} + takeApart(15, 4, 16);
// Ready-to-use stock is taken out, not taken apart (`packages/deadvox/SLICE-5.md`, "Bulk stock").
// A stock pile is judged by its height in the world, so capacity follows sheet thickness up to one block
// (`packages/deadvox/SLICE-5.md`, "Bulk stock"). No sheet model carries a thickness, and a true 1 mm sheet is
// finer than the pile can show, so `sheetThickness` is the drawn thickness of one sheet, chosen to read as a
// separate sheet in the pile.
local blockHeight = 1;
local bearerHeight = 0.06;
local sheetThickness = 0.03;
local sheetLayers = std.floor((blockHeight - bearerHeight) / sheetThickness);
local sheetBox = function(layer) {
  // Each sheet lies a little off the one below.
  position: [0.05 + 0.07 * (layer % 4), bearerHeight + layer * sheetThickness, 0.05 + 0.05 * ((layer * 3) % 5)],
  size: [2.7, sheetThickness, 2.7],
  color: ['#aab4b8', '#98a2a6', '#a2acb0', '#8d9296'][layer % 4],
};
local bulkStock = [
  {
    local fullShape = self.shape,
    id: 'sheet_metal_stack',
    name: 'Sheet metal stack',
    size: [3, 1, 3],
    color: '#aab4b8',
    material: 'steel',
    shape: [
      { position: [0.1, 0, 0.1], size: [0.15, bearerHeight, 2.8], color: '#6a4e33' },
      { position: [2.75, 0, 0.1], size: [0.15, bearerHeight, 2.8], color: '#6a4e33' },
    ] + [sheetBox(layer) for layer in std.range(0, sheetLayers - 1)],
    container: {
      stockpile: true,
      accepts: ['sheet_steel', 'sheet_steel_small'],
      maxCount: sheetLayers,
      pockets: [{ layout: 'pile', handlingSimSeconds: 1.2 }],
    },
    stockAppearance: {
      fullCount: sheetLayers,
      // One step per sheet, so the pile grows across the full height.
      steps: [{ from: 0, shape: fullShape[:2] }] + [
        { from: (layer - 1) / sheetLayers + 0.001, shape: fullShape[:2 + layer] }
        for layer in std.range(1, sheetLayers)
      ],
    },
  },
];
local basics = shape.colliding({
  furniture: [
    {
      id: 'rug',
      name: 'Rug',
      size: [4, 1, 2],
      color: '#7a2f2f',
      solid: false,
      cover: true,
      shape: [{ position: [0.05, 0, 0.05], size: [3.9, 0.06, 1.9] }],
    },
    {
      id: 'bedroll',
      name: 'Bedroll',
      size: [2, 1, 4],
      color: '#5b5f3c',
      solid: false,
      cover: true,
      rest: { quality: 0.3, sleep: true },
      shape: [
        { position: [0.1, 0, 0.1], size: [1.8, 0.08, 3.8] },
        { position: [0.3, 0.08, 0.2], size: [1.4, 0.1, 0.7], color: '#c9c3a8' },
      ],
    },
    {
      id: 'tarp',
      name: 'Tarp',
      size: [3, 1, 2],
      color: '#3d5a6c',
      solid: false,
      cover: true,
      shape: [{ position: [0.05, 0, 0.05], size: [2.9, 0.04, 1.9] }],
    },
    {
      id: 'kitchen_cupboard',
      name: 'Kitchen cupboard',
      size: [2, 2, 1],
      color: '#8a6a48',
      wear: { from: 0, to: 0.5 },
      appearance: { kind: 'cabinet', surface: 'wood' },
      container: { pockets: [{ grid: [8, 6], handlingSimSeconds: 1.0 }] },
    },
    {
      id: 'counter',
      name: 'Kitchen counter',
      size: [2, 2, 1],
      color: '#b8b2a6',
      appearance: { kind: 'drawers', surface: 'plastic' },
      container: { pockets: [{ grid: [8, 5], handlingSimSeconds: 1.0 }] },
    },
    {
      id: 'wardrobe',
      name: 'Wardrobe',
      size: [2, 4, 1],
      color: '#6e5037',
      wear: { from: 0, to: 0.4 },
      appearance: { kind: 'cabinet', surface: 'wood' },
      container: { pockets: [{ grid: [9, 18], handlingSimSeconds: 1.2 }] },
    } + takeApartPlanks(25, 6, 12, [{ item: 'hinge_set', count: 1, fractions: recovered, rounding: 'floor' }]),
    {
      id: 'desk',
      name: 'Desk',
      size: [3, 2, 2],
      color: '#7a5c3e',
      shape: [
        { position: [0, 1.7, 0], size: [3, 0.2, 2], color: '#8a6a48' },
        { position: [0.05, 0, 0.1], size: [1, 1.7, 1.85] },
        { position: [0.1, 1.2, 0], size: [0.9, 0.42, 0.1], color: '#6a4e33' },
        { position: [0.1, 0.65, 0], size: [0.9, 0.42, 0.1], color: '#6a4e33' },
        { position: [0.1, 0.1, 0], size: [0.9, 0.42, 0.1], color: '#6a4e33' },
        { position: [0.45, 1.38, 0], size: [0.2, 0.06, 0.1], color: '#2c2a28' },
        { position: [0.45, 0.83, 0], size: [0.2, 0.06, 0.1], color: '#2c2a28' },
        { position: [0.45, 0.28, 0], size: [0.2, 0.06, 0.1], color: '#2c2a28' },
        { position: [2.75, 0, 0.1], size: [0.2, 1.7, 1.85] },
        { position: [1.05, 0.9, 1.75], size: [1.7, 0.8, 0.1] },
      ],
      container: { pockets: [{ grid: [5, 3], handlingSimSeconds: 1.0 }] },
    } + takeApartPlanks(20, 4, 10),
    {
      id: 'shelf',
      name: 'Shelf',
      size: [2, 4, 1],
      color: '#8d7355',
      serves: ['storage'],
      shape: [
        { position: [0, 0, 0], size: [0.12, 4, 1] },
        { position: [1.88, 0, 0], size: [0.12, 4, 1] },
        { position: [0.12, 0, 0.88], size: [1.76, 3.9, 0.12] },
        { position: [0, 3.88, 0], size: [2, 0.12, 1] },
        { position: [0.12, 0.1, 0], size: [1.76, 0.1, 0.88] },
        { position: [0.12, 1.0, 0], size: [1.76, 0.1, 0.88] },
        { position: [0.12, 1.9, 0], size: [1.76, 0.1, 0.88] },
        { position: [0.12, 2.8, 0], size: [1.76, 0.1, 0.88] },
      ],
      container: { pockets: [{ grid: [9, 18], handlingSimSeconds: 0.8 }] },
    } + takeApartPlanks(20, 4, 8),
    {
      id: 'workbench',
      name: 'Workbench',
      size: [3, 2, 2],
      color: '#98734f',
      shape: [
        { position: [0.1, 0, 0.1], size: [0.2, 1.6, 0.2] },
        { position: [2.7, 0, 0.1], size: [0.2, 1.6, 0.2] },
        { position: [0.1, 0, 1.7], size: [0.2, 1.6, 0.2] },
        { position: [2.7, 0, 1.7], size: [0.2, 1.6, 0.2] },
        { position: [0.3, 1.3, 0.1], size: [2.4, 0.25, 0.1] },
        { position: [0.3, 1.3, 1.8], size: [2.4, 0.25, 0.1] },
        { position: [0.3, 0.5, 0.3], size: [2.4, 0.1, 1.4] },
        { position: [0, 1.6, 0], size: [3, 0.3, 2] },
        { position: [2.4, 1.9, 0.1], size: [0.4, 0.1, 0.4] },
      ],
      workstation: {
        id: 'workbench',
        qualities: { clamping: 1 },
        workFactorBonus: 0.2,
      },
    } + takeApartPlanks(30, 6, 8),
    {
      id: 'grinding_wheel',
      name: 'Grinding wheel',
      size: [2, 2, 2],
      color: '#4d5a4a',
      material: 'steel',
      shape: [
        { position: [0.4, 0, 0.4], size: [1.2, 0.1, 1.2], color: '#2f3331' },
        { position: [0.85, 0.1, 0.85], size: [0.3, 1.3, 0.3], color: '#2f3331' },
        { position: [0.6, 1.4, 0.75], size: [0.8, 0.4, 0.5] },
        { position: [0.45, 1.3, 0.65], size: [0.15, 0.7, 0.7], color: '#8a857c' },
        { position: [1.4, 1.3, 0.65], size: [0.15, 0.7, 0.7], color: '#8a857c' },
      ],
      workstation: {
        id: 'grinding_wheel',
        qualities: { sharpening: 1 },
        workFactorBonus: 0.2,
      },
    },
    crate,
  ] + bulkStock + [
    {
      // A cast-iron stove with a hotplate: the one fire that heats the room and cooks.
      id: 'wood_stove', name: 'Wood stove', size: [2, 3, 2], color: '#343536', material: 'steel',
      serves: ['cooking', 'heating'],
      container: { pockets: [{ name: 'Firebox', grid: [4, 4], handlingSimSeconds: 1 }] },
      heatSource: { level: 1, pocket: 0, fuels: ['wood', 'charcoal'] },
      shape: [
        { position: [0.2, 0.25, 0.2], size: [1.6, 1.5, 1.6] },
        { position: [0.3, 0, 0.3], size: [0.2, 0.25, 0.2] },
        { position: [1.5, 0, 0.3], size: [0.2, 0.25, 0.2] },
        { position: [0.3, 0, 1.5], size: [0.2, 0.25, 0.2] },
        { position: [1.5, 0, 1.5], size: [0.2, 0.25, 0.2] },
        { position: [0.65, 1.75, 0.6], size: [0.7, 1.25, 0.7] },
        { position: [0.45, 0.55, 0.12], size: [1.1, 0.9, 0.08], color: '#17191a' },
        { position: [1.4, 0.8, 0.04], size: [0.12, 0.35, 0.08], color: '#a5a09a' },
      ],
    },
    {
      // A ring of stones round a bed of ash: the fire a player can build without metal or tools.
      id: 'fire_pit', name: 'Fire pit', size: [2, 1, 2], color: '#77726a', material: 'stone',
      // The mass of what its build recipe takes, not the estimate from its volume.
      massKg: 2.48,
      container: { pockets: [{ name: 'Firebox', grid: [4, 4], handlingSimSeconds: 1 }] },
      heatSource: { level: 1, pocket: 0, fuels: ['wood', 'charcoal'] },
      shape: [
        { position: [0.35, 0, 0.35], size: [1.3, 0.08, 1.3], color: '#3b3835' },
      ] + [
        { position: [x, 0, z], size: [0.42, 0.36, 0.42], color: ['#77726a', '#8a857c'][std.floor((x + z) * 10) % 2] }
        for x in [0.08, 0.55, 1.03, 1.5]
        for z in [0.08, 1.5]
      ] + [
        { position: [x, 0, z], size: [0.42, 0.3, 0.42], color: '#827b71' }
        for x in [0.08, 1.5]
        for z in [0.55, 1.03]
      ],
    } + {
      takeApart: {
        yield: {
          timeGameMinutes: 5,
          skill: 'crafting',
          yields: [
            { item: 'rubble_stone', count: 12, fractions: recovered, rounding: 'floor' },
            // Fewer than go in: stones come out as they went, the sticks in a used pit are partly burnt.
            { item: 'stick', count: 2, fractions: recovered, rounding: 'floor' },
          ],
        },
      },
    },
    {
      // Split logs stacked ends out, the winter's fuel for a wood stove; courses alternate bark tones so the stack
      // reads as logs, and the cut ends show on the front.
      id: 'log_pile', name: 'Log pile', size: [3, 3, 2], color: '#6b5137', material: 'wood',
      serves: ['firewood'],
      // No less than the most wood it can give weighs, so moving the pile never moves wood for less.
      massKg: 48,
      // Kindling too: a first fire needs sticks, and felling takes a saw while an offcut gives a novice none.
      takeApart: {
        yield: {
          timeGameMinutes: 5,
          skill: 'crafting',
          yields: [
            { item: 'log', count: 10, fractions: recovered, rounding: 'floor' },
            { item: 'stick', count: 16, fractions: recovered, rounding: 'floor' },
          ],
        },
      },
      shape: [
        { position: [0.05, 0.5 * course, 0.1], size: [2.9, 0.46, 1.85], color: ['#6b5137', '#5c4630'][course % 2] }
        for course in std.range(0, 4)
      ] + [
        { position: [0.08 + 0.48 * log, 0.5 * course + 0.04, 0.04], size: [0.42, 0.4, 0.06], color: '#c39a66' }
        for course in std.range(0, 4)
        for log in std.range(0, 5)
      ],
    },
    {
      id: 'bed',
      name: 'Bed',
      size: [2, 1, 4],
      color: '#6f7f95',
      shape: [
        { position: [0.05, 0, 0.05], size: [0.12, 0.2, 0.12], color: '#5e4630' },
        { position: [1.83, 0, 0.05], size: [0.12, 0.2, 0.12], color: '#5e4630' },
        { position: [0.05, 0, 3.83], size: [0.12, 0.2, 0.12], color: '#5e4630' },
        { position: [1.83, 0, 3.83], size: [0.12, 0.2, 0.12], color: '#5e4630' },
        { position: [0.05, 0.2, 0.05], size: [1.9, 0.15, 3.83], color: '#7a5a3e' },
        { position: [0.04, 0.2, 3.88], size: [1.92, 0.8, 0.12], color: '#6a4d34' },
        { position: [0.04, 0.2, 0], size: [1.92, 0.4, 0.1], color: '#6a4d34' },
        { position: [0.1, 0.35, 0.1], size: [1.8, 0.22, 3.78], color: '#d9d4c6' },
        { position: [0.08, 0.57, 0.1], size: [1.84, 0.1, 2.5], color: '#6f7f95' },
        { position: [0.2, 0.57, 3.2], size: [0.75, 0.14, 0.6], color: '#ece9df' },
        { position: [1.05, 0.57, 3.2], size: [0.75, 0.14, 0.6], color: '#ece9df' },
      ],
      rest: { quality: 1, sleep: true },
    } + takeApartPlanks(20, 4, 8, [{ item: 'rag', count: 4, fractions: recovered, rounding: 'floor' }]),
    {
      id: 'chair',
      name: 'Chair',
      size: [1, 2, 1],
      color: '#8b7355',
      wear: { from: 0, to: 0.7 },
      shape: [
        { position: [0.12, 0, 0.12], size: [0.16, 0.92, 0.16] },
        { position: [0.72, 0, 0.12], size: [0.16, 0.92, 0.16] },
        { position: [0.12, 0, 0.72], size: [0.16, 0.92, 0.16] },
        { position: [0.72, 0, 0.72], size: [0.16, 0.92, 0.16] },
        { position: [0.06, 0.9, 0.06], size: [0.88, 0.18, 0.88] },
        { position: [0.06, 1.06, 0.83], size: [0.88, 0.88, 0.11] },
      ],
      rest: { quality: 1 },
    } + takeApart(10, 3, 6),
    {
      id: 'sofa',
      name: 'Sofa',
      size: [4, 2, 2],
      color: '#66776d',
      wear: { from: 0.1, to: 0.7 },
      shape: [
        { position: [0.45, 0, 0], size: [3.1, 0.3, 2] },
        { position: [0.45, 0.3, 0], size: [1.52, 0.6, 1.5] },
        { position: [2.03, 0.3, 0], size: [1.52, 0.6, 1.5] },
        { position: [0.45, 0.3, 1.5], size: [3.1, 1.45, 0.5] },
        { position: [0, 0, 0], size: [0.45, 1.2, 2] },
        { position: [3.55, 0, 0], size: [0.45, 1.2, 2] },
      ],
      rest: { quality: 0.5, sleep: true },
    },
    woodDoor,
    woodDoor + {
      id: 'improvised_wood_door',
      name: 'Improvised wooden door and frame',
      breach: { minimumStrength: 2, durability: 80 },
    } + takeApart(20, 8, 8),
    woodDoor + {
      id: 'flimsy_wood_door', name: 'Flimsy wooden door',
      breach: { minimumStrength: 3.5, durability: 60 },
      door: woodDoor.door + {
        methods: woodDoor.door.methods + {
          pry: flimsyPry,
          hammer: woodDoor.door.methods.hammer + {
            timeSimSeconds: woodDoor.door.methods.hammer.timeSimSeconds * flimsyToWoodPryRatio,
            fastestTimeSimSeconds: woodDoor.door.methods.hammer.fastestTimeSimSeconds * flimsyToWoodPryRatio,
          },
        },
        // An interior door turns on a knob rather than a lever.
        detail: detail.panelled + {
          handle: { kind: 'knob', fromFreeEdge: 0.08, along: 0.48, length: 0.06, thickness: 0.02 },
        },
      },
    },
    woodDoor + {
      id: 'steel_armoury_door', name: 'Steel armoury door', color: '#626a70', material: 'steel',
      breach: { minimumStrength: 9, durability: 300 },
      door: woodDoor.door + {
        methods: {
          hammer: woodDoor.door.methods.hammer + { timeSimSeconds: 12, fastestTimeSimSeconds: 7 },
          cut: forcing {
            quality: 'flame_cutting', level: 1,
            timeSimSeconds: 90, fastestTimeSimSeconds: 45,
            strikeIntervalSimSeconds: 1, strikeSound: 'lock_pry', fuel: 1,
          },
        },
        detail: detail.flush,
      },
    },
  ],
});
// Ladders and roof hatches (`packages/deadvox/DESIGN.md`, "Ladders and hatches"). A ladder is stacked one piece per
// layer, so one piece serves any height. A ladder up a roof edge reaches the roof's layer, so the climb ends with the
// feet level with the roof; one under a hatch ends below it, and the climber steps up through the open hatch.
local unshaped = [
  {
    id: 'ladder',
    name: 'Ladder',
    // Two cells wide, so the climber's body fits between its rails and up through a hatch.
    size: [2, 1, 1],
    color: '#7d7a72',
    solid: false,
    shape: [rail(0.1), rail(1.78), rung(0.2), rung(0.7)],
    climbable: { speedMetresPerSimSecond: 1.5 },
  },
  {
    id: 'roof_hatch',
    name: 'Roof hatch',
    // Long enough along the climb for the climber's body, which the ladder holds on its centre line. A piece faces
    // its hinge, so it is placed with a long side hinged: the open lid then stands beside the climb, and neither way off
    // the ladder's top runs into it.
    size: [3, 1, 2],
    color: '#8d969a',
    material: 'steel',
    breach: { minimumStrength: 9, durability: 300 },
    door: { methods: {}, handlingSimSeconds: 0.8, hatch: true, detail: detail.hatch },
  },
  {
    id: 'key_box',
    name: 'Key box',
    size: [1, 1, 1],
    color: '#666666',
    appearance: { kind: 'door', surface: 'painted-metal' },
    container: { pockets: [{ name: 'Inside', grid: [2, 1], handlingSimSeconds: 0.2 }] },
  },
];
{
  furnitureMaterials: [
    {
      id: 'plastic', drops: { default: 'item_drop_wood' }, blowSounds: { noDamage: 'bash_no_damage', damage: 'bash_damage' },
      // Heat melts plastic through fastest, as players expect, so it lands whole like every other kind.
      resistance: resistance(0, 0, 0, 0, 0, 0, 0, 0, 0),
      damaged: [
        { from: 0.01, tint: '#4a4a44', strength: 0.15 },
        { from: 0.4, tint: '#4a4a44', strength: 0.35 },
        { from: 0.75, tint: '#e8e4d0', strength: 0.4 },
      ],
    },
  ],
  furniture: breach.breakable(basics.furniture + unshaped),
  // Fresh planks nailed across a leaf, paler than the door, so the boarded side reads from across a room. The window
  // covers read apart at a glance: gapped pale planks, one grey sheet on dark battens, and a dull drawn cloth.
  boardings: [
    {
      id: 'wood_door_boarding',
      name: 'Wooden door boarding',
      fits: 'door',
      color: '#a0763f',
      thicknessBlocks: 0.12,
      boards: [
        { from: 0.15, height: 0.1 },
        { from: 0.45, height: 0.1 },
        { from: 0.75, height: 0.1 },
      ],
      takeApart: {
        timeGameMinutes: 10,
        skill: 'crafting',
        yields: [
          { item: 'wooden_plank', count: 3, fractions: recovered, rounding: 'floor' },
          { item: 'nails', count: 8, fractions: recovered, rounding: 'floor' },
        ],
      },
    },
    {
      id: 'wood_window_boarding',
      name: 'Wooden window boarding',
      fits: 'window',
      color: '#a0763f',
      thicknessBlocks: 0.12,
      boards: [
        { from: 0.06, height: 0.16 },
        { from: 0.3, height: 0.16 },
        { from: 0.54, height: 0.16 },
        { from: 0.78, height: 0.16 },
      ],
      takeApart: {
        timeGameMinutes: 10,
        skill: 'crafting',
        yields: [
          { item: 'wooden_plank', count: 3, fractions: recovered, rounding: 'floor' },
          { item: 'nails', count: 12, fractions: recovered, rounding: 'floor' },
        ],
      },
    },
    {
      id: 'sheet_window_panel',
      name: 'Sheet metal window panel',
      fits: 'window',
      color: '#8c949a',
      thicknessBlocks: 0.04,
      boards: [{ from: 0.02, height: 0.96 }],
      battens: {
        color: '#6e5232',
        thicknessBlocks: 0.1,
        strips: [{ from: 0.02, width: 0.12 }, { from: 0.44, width: 0.12 }, { from: 0.86, width: 0.12 }],
      },
    },
    {
      id: 'window_curtain',
      name: 'Window curtain',
      fits: 'window',
      color: '#7b6a8c',
      thicknessBlocks: 0.05,
      boards: [{ from: 0.04, height: 0.92 }],
      curtain: { gatheredShare: 0.16, handlingSimSeconds: 1 },
    },
  ],
}
