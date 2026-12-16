local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local charger = import 'packages/mods/skelly.household-electrical/charger-instruments.libsonnet';
local recovered = [0.5, 0.6, 0.7, 0.8, 0.9, 1];
breach.breaking(shape.colliding({
  furniture: [
    {
      id: 'fridge',
      power: { device: 'house_fridge', fuelLitres: 0, enabled: true },
      name: 'Fridge',
      serves: ['cold_storage'],
      size: [2, 4, 2],
      color: '#d8dcd8',
      appearance: { kind: 'fridge', surface: 'painted-metal' },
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
        light: { color: '#ffdea5', intensity: 15.9, radius: 8, seenFrom: 80, emissive: 0.7, offset: [0, 2, 0] } },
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
      power: { device: 'portable_battery_charger', fuelLitres: 0, enabled: true, instruments: charger.look },
      charger: { pocket: 0, efficiency: 0.75 },
    },
  ],
}))
