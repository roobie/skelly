// One hill of exposed rock between a heath on its east and a wet hollow on its west, a dirt track across its foot. Every
// look pack stands on this same land and differs only in where the player starts and whether the rock's knobs stand, so
// the reviewer travels to nothing: each stop is its own pack, and a pair differs in one thing. The cover rules are the
// Holdout's own crest and cliff bands over flat ground.
const rectangle = (x0: number, z0: number, x1: number, z1: number) => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
const GROUND = 21;
const EYE = 0.5;

/** Where a pack starts the player: a standing position on the land's grid, and the way it faces. */
export interface Stop {
  readonly position: readonly [number, number, number];
  readonly bearing: number;
}

/** The foot of the hill, facing the crest, with the heath on the right and the hollow on the left. */
const FOOT: Stop = { position: [0, GROUND + EYE, 26], bearing: 0 };

export interface RockLandOptions {
  readonly knobs: boolean;
  readonly stop?: Stop;
  /** A second track straight across the hill's crest, over the rock's own mix. */
  readonly crossing?: boolean;
}

const track = (z: number, x0: number, x1: number) => ({
  points: [
    [x0, z],
    [x1, z],
  ],
  width: 2,
  surface: 'dirt',
});

export const rockLand = (id: string, { knobs, stop = FOOT, crossing = false }: RockLandOptions) => ({
  id,
  demo: true,
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  bounds: { x0: -104, z0: -108, x1: 104, z1: 44 },
  ground: GROUND,
  // Broad enough that its crest band is wider than the mix's reach and its flanks stay near the Holdout's grades.
  terrain: [{ kind: 'hill', centre: [0, -40], radii: [60, 60], rise: 16 }],
  tracks: [track(34, -100, 100), ...(crossing ? [track(-40, -30, 30)] : [])],
  buildings: [],
  player: { position: stop.position, bearing: stop.bearing },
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

/** The stops the look packs name, each a position on the land's standing grid. */
export const STOPS = {
  crest: { position: [0.25, 37.5, -44], bearing: 150 },
  // On the hill's north side, facing uphill at rock faces that look north towards the sun; the south flank shows only the
  // faces turned from it.
  flank: { position: [0.25, 29.5, -70.5], bearing: 180 },
  heatherEdge: { position: [48, 21.5, 14], bearing: 90 },
  mud: { position: [-56, 21.5, 22], bearing: 240 },
  track: { position: [-12, 35.5, -34], bearing: 20 },
} satisfies Record<string, Stop>;
