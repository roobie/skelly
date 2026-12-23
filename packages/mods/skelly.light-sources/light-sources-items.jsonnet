// Disassembly recovers a rolled share of each part, rounded down.
local salvage = [0.5, 0.6, 0.7, 0.8, 0.9, 1];
local yield(item, count) = { item: item, count: count, fractions: salvage, rounding: 'floor' };
local disassembly(timeGameMinutes, yields) = { timeGameMinutes: timeGameMinutes, skill: 'crafting', yields: yields };

local burns(ignition, douse, sprint, stow, drop, relight) = {
  ignition: ignition,
  douse: douse,
  sprint: sprint,
  stow: stow,
  drop: drop,
  relight: relight,
};

(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    {
      id: 'torch',
      name: 'Torch',
      category: 'light',
      buoyancy: 'wood',
      weight: 350,
      size: [1, 4],
      description: 'Rags and wax wrapped tightly around a stick.',
      model: 'torch',
      disassembly: disassembly(10, [yield('stick', 1), yield('rag', 2), yield('wax', 1)]),
      light: {
        radius: 6,
        seenFrom: 60,
        color: '#ffb36b',
        intensity: 3.1,
        emissive: 0.6,
        flame: { heightMetres: 0.14, radiusMetres: 0.035 },
        burnTimeGameHours: 4,
        burning: burns('firestarter', douse=true, sprint='stay', stow='refuse', drop='stay', relight=true),
      },
    },
    {
      id: 'candle',
      name: 'Candle',
      category: 'light',
      weight: 150,
      size: [1, 1],
      description: 'A wax candle with a rag wick.',
      model: 'candle',
      disassembly: disassembly(5, [yield('wax', 2), yield('rag', 1)]),
      light: {
        radius: 3,
        seenFrom: 15,
        color: '#ffd28a',
        // Enough that the candle alone, held, lights a page at night (senses `illumination`, `readingThreshold`).
        intensity: 1.5,
        flame: { heightMetres: 0.03, radiusMetres: 0.007 },
        burnTimeGameHours: 6,
        burning: burns('firestarter', douse=true, sprint='douse', stow='douse', drop='stay', relight=true),
      },
    },
    {
      id: 'oil_lamp',
      name: 'Oil lamp',
      category: 'light',
      buoyancy: 'metal',
      size: [2, 3],
      description: 'A table lamp that burns lamp oil. It keeps burning where it is set down.',
      model: 'oil_lamp',
      disassembly: disassembly(5, [yield('scrap_steel', 2)]) + {
        liquidRecovery: { fractions: salvage, rounding: 'floor' },
      },
      vessel: {
        capacityMicrolitres: 400000,
        pour: { incrementMicrolitres: 10000, microlitresPerSimSecond: 50000 },
        accepts: ['lamp_fuel'],
        initialContents: { kind: 'filled', liquid: 'lamp_fuel', volumeMicrolitres: 400000 },
      },
      light: {
        radius: 8,
        seenFrom: 80,
        color: '#ffc477',
        intensity: 2,
        flame: { heightMetres: 0.05, radiusMetres: 0.02 },
        liquidFuel: { accepts: ['lamp_fuel'], microlitresPerGameSecond: 14 },
        burning: burns('firestarter', douse=true, sprint='douse', stow='douse', drop='stay', relight=true),
      },
    },
    {
      id: 'lighter',
      name: 'Lighter',
      category: 'light',
      size: [1, 1],
      light: { radius: 2, seenFrom: 10, color: '#ffd28a', intensity: 0.32, fuelPerGameHour: 10 },
      igniter: { capacity: 100, perIgnition: 1 },
      model: 'lighter',
    },
    {
      id: 'matches',
      name: 'Box of matches',
      category: 'light',
      buoyancy: 'wood',
      size: [1, 1],
      igniter: { capacity: 10, perIgnition: 1 },
      model: 'matches',
    },
  ],
  recipes: [
    {
      id: 'torch',
      category: 'lighting',
      tags: ['wood', 'textile'],
      searchTerms: [],
      result: { item: 'torch', count: 1 },
      timeGameMinutes: 20,
      skills: { crafting: 0 },
      qualities: { cutting: 1 },
      components: [
        [{ item: 'stick', count: 1 }],
        [{ item: 'rag', count: 2 }],
        [{ item: 'wax', count: 1 }],
      ],
    },
    {
      id: 'candle',
      category: 'lighting',
      tags: [],
      searchTerms: [],
      result: { item: 'candle', count: 1 },
      timeGameMinutes: 10,
      skills: { crafting: 0 },
      qualities: { cutting: 1 },
      components: [[{ item: 'wax', count: 2 }], [{ item: 'rag', count: 1 }]],
      workstation: null,
    },
  ],
})
