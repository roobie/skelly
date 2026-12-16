local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local socket = import 'tools/jsonnet/lib/power-socket.libsonnet';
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
      // item here); a take-apart yield is skill-rolled only (`packages/deadvox/docs/crafting.md`, "Work and progression").
      takeApart: { yield: {
        timeGameMinutes: 30,
        skill: 'mechanics',
        yields: [
          { item: 'sheet_metal', count: 1, fractions: recovered, rounding: 'floor' },
          { item: 'sheet_metal_small', count: 16, fractions: recovered, rounding: 'floor' },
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
      // Drawn at its real size, a hand's width of plastic on the floor, so it fills too little of its block to stop
      // anyone and stays walkable like a rug.
      solid: false,
      shape: [
        { position: [0.36, 0, 0.41], size: [0.28, 0.045, 0.18] },
        { position: [0.4, 0.045, 0.46], size: [0.14, 0.005, 0.06], color: '#141516' },
        { position: [0.4, 0.05, 0.475], size: [0.008, 0.02, 0.03], color: '#c8b273' },
        { position: [0.532, 0.05, 0.475], size: [0.008, 0.02, 0.03], color: '#c8b273' },
        { position: [0.36, 0.045, 0.41], size: [0.28, 0.03, 0.05] },
        { position: [0.36, 0.045, 0.52], size: [0.28, 0.03, 0.07] },
        { position: [0.36, 0.045, 0.46], size: [0.04, 0.03, 0.06] },
        { position: [0.54, 0.045, 0.46], size: [0.1, 0.03, 0.06] },
        { position: [0.565, 0.075, 0.475], size: [0.05, 0.002, 0.03], color: '#c9c6bc' },
        { position: [0.6, 0.075, 0.545], size: [0.02, 0.006, 0.02], color: '#6a2a22' },
        // Its flex ends in a small inline connector, the inlet facing away from the charger.
        { position: [0.49, 0, 0.2], size: [0.02, 0.015, 0.21], color: '#1b1b1b' },
        { position: [0.42, 0, 0.08], size: [0.16, 0.26, 0.12], color: '#1b1b1b' },
      ],
      container: { pockets: [{ grid: [1, 1], handlingSimSeconds: 1 }] },
      power: {
        device: 'portable_battery_charger', fuelLitres: 0, enabled: true,
        sockets: [socket.mount([0.5, 0.13, 0.08], '-z', 0.55)],
      },
      charger: { batteries: ['rechargeable_aa_battery'], pocket: 0, efficiency: 0.75 },
    },
  ],
}))
