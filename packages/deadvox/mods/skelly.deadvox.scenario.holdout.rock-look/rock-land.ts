// One hill of exposed rock between a heath on its east and a wet hollow on its west, a dirt track across its foot. The
// start stands at the foot facing the crest, with the heath on the right and the hollow on the left a short walk away.
// The two packs share this land and differ only in whether the rock's knobs stand, so a look compares both from the same
// spot. The cover rules are the Holdout's own crest and cliff bands over flat ground.
const rectangle = (x0: number, z0: number, x1: number, z1: number) => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
const GROUND = 21;
const EYE = 0.5;

export const rockLand = (id: string, knobs: boolean) => ({
  id,
  demo: true,
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  bounds: { x0: -104, z0: -108, x1: 104, z1: 44 },
  ground: GROUND,
  // Broad enough that its crest band is wider than the mix's reach and its flanks stay near the Holdout's grades.
  terrain: [{ kind: 'hill', centre: [0, -40], radii: [60, 60], rise: 16 }],
  tracks: [
    {
      points: [
        [-100, 34],
        [100, 34],
      ],
      width: 2,
      surface: 'dirt',
    },
  ],
  buildings: [],
  player: { position: [0, GROUND + EYE, 26], bearing: 0 },
  actors: [],
  woodlands: [
    { profile: 'wetland', polygon: rectangle(-100, 0, -52, 28) },
    { profile: 'heath', polygon: rectangle(52, 0, 100, 28) },
  ],
  cover: {
    slopeStepMetres: 2,
    breakup: { wavelengthMetres: 30, heightMetres: 0.5, slope: 0.02, waterMetres: 0 },
    rules: [
      { id: 'crests', when: { heightMetres: { atLeast: 9 } }, classes: ['rock'] },
      { id: 'cliffs', when: { slope: { atLeast: 0.2 } }, classes: ['rock'] },
      { id: 'floors', classes: ['pasture'] },
    ],
  },
  ...(knobs ? { knobs: true } : {}),
});
