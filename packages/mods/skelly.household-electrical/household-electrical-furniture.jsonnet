local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local socket = import 'tools/jsonnet/lib/power-socket.libsonnet';
local charger = import 'packages/mods/skelly.household-electrical/charger-instruments.libsonnet';
local recovered = [0.5, 0.6, 0.7, 0.8, 0.9, 1];
breach.breaking(shape.colliding({
  furniture: [
    {
      id: 'fridge',
      power: {
        device: 'house_fridge', fuelLitres: 0, enabled: true,
        sockets: [socket.mount([0.36, 0.6, 0.134], '-z')],
      },
      name: 'Fridge',
      serves: ['cold_storage'],
      coldFoodRate: 0.25,
      size: [2, 4, 2],
      color: '#d8dcd8',
      material: 'steel',
      // Its shape, unlike the plain painted-metal box it replaced, gives the estimate no hint that it is metal.
      massKg: 80,
      // Painted metal doors on a darker body, the handles by their free edge and a kick grille low on the lower door.
      // The inlet sits under the lower handle, on the front, so it stays in reach with the fridge against a wall.
      local panel = '#d6dad6', local dark = '#a5a8a5', local metal = '#91979a',
      shape: [
        { position: [0.05, 0.05, 0.17], size: [1.9, 3.9, 1.78], color: dark },
        { position: [0.05, 2.65, 0.134], size: [1.9, 1.3, 0.036], color: panel },
        { position: [0.05, 0.05, 0.134], size: [1.9, 2.5, 0.036], color: panel },
      ] + [
        { position: [0.335, y, 0.086], size: [0.05, 0.05, 0.072], color: metal }
        for y in [3.435, 2.915, 2.215, 1.335]
      ] + [
        { position: [0.335, 2.915, 0.074], size: [0.05, 0.57, 0.024], color: metal },
        { position: [0.335, 1.335, 0.074], size: [0.05, 0.93, 0.024], color: metal },
      ] + [
        { position: [0.35, y, 0.1298], size: [1.3, 0.032, 0.0036], color: dark }
        for y in [0.144, 0.224, 0.304]
      ],
      upright: true,
      // Cataclysm: DDA's fridge uncraft yields one large and sixteen small sheets (its coils and compressor have no
      // item here), and its flex and wiring come out as cable; a take-apart yield is skill-rolled only
      // (`packages/deadvox/docs/crafting.md`, "Work and progression").
      takeApart: { yield: {
        timeGameMinutes: 30,
        skill: 'mechanics',
        yields: [
          { item: 'sheet_steel', count: 1, fractions: recovered, rounding: 'floor' },
          { item: 'sheet_steel_small', count: 16, fractions: recovered, rounding: 'floor' },
          { item: 'old_cable', count: 2, fractions: recovered, rounding: 'floor' },
        ],
      } },
      container: {
        pockets: [
          {
            grid: [5, 14],
            handlingSimSeconds: 1.0,
          },
        ],
      },
    },
    {
      id: 'electric_lamp', name: 'Electric lamp', size: [1, 3, 1], color: '#dbca99', material: 'steel',
      power: { device: 'lab_light', fuelLitres: 0, enabled: true,
        // From the shade, the piece's top cell.
        light: { color: '#ffdea5', intensity: 15.9, radius: 8, seenFrom: 80, emissive: 0.7, offset: [0, 2, 0] },
        // An inlet clipped to the stem at hand height.
        sockets: [socket.mount([0.5, 0.9, 0.44], '-z')] },
      // The stem is thick enough to fill `solidFill` of its middle cell, so the lamp blocks its whole height.
      shape: [
        { position: [0.25, 0, 0.25], size: [0.5, 0.08, 0.5], color: '#3a3c3f' },
        { position: [0.44, 0.08, 0.44], size: [0.12, 2.2, 0.12], color: '#8a8f94' },
        { position: [0.2, 2.2, 0.2], size: [0.6, 0.6, 0.6] },
        { position: [0.44, 2.8, 0.44], size: [0.12, 0.05, 0.12], color: '#8a8f94' },
      ],
    },
    {
      id: 'battery_charger',
      name: 'Battery charger',
      size: [1, 1, 1],
      color: '#3a3c3f',
      material: 'steel',
      // Drawn at about a hand's span of plastic on the floor, so it fills too little of its block to stop anyone and
      // stays walkable like a rug. Its flex is the instruments' lead, drawn plugged in or lying slack.
      solid: false,
      shape: charger.body,
      stockAppearance: charger.stockAppearance,
      // The pocket admits one cell, and the charger takes exactly what the pocket admits.
      container: {
        pockets: [{ grid: [1, 1], handlingSimSeconds: 1 }],
        accepts: ['rechargeable_aa_battery'],
        maxCount: 1,
      },
      // The cable's inlet, on the block beside the body (`charger-instruments.libsonnet`, `body`).
      power: {
        device: 'portable_battery_charger', fuelLitres: 0, enabled: true, instruments: charger.look,
        sockets: [socket.mount([0.17, 0.09, 0.5], '-x', 0.55)],
      },
      charger: { pocket: 0, efficiency: 0.75 },
    },
  ],
}))
