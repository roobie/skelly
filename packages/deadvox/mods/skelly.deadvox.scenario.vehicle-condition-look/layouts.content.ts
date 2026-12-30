// The vehicle condition look's fixture site: field cars side by side at the start of a straight run, alike but for their
// condition, with a hill past the run and flat ground before it to turn on. The first is the Holdout's starting car.
import holdout from '../../../../tools/content/lib/holdout-worn-4x4.json' with { type: 'json' };

const ground = 20.5;
const top = ground + 0.5;

const { blueprint, wear } = holdout;

/** How far apart the cars stand, so a tester gets out of one and works on the next. */
const LANE_METRES = 8;

// Every car is fuelled alike, so only its condition sets it apart.
const fuel = { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30_000_000 } };

/** Each car from near to far, in the direction the README counts them in. */
const lanes: readonly (readonly [key: string, lane: number, wear?: Readonly<Record<string, number>>])[] = [
  ['holdout', 0, wear],
  ['sound', 1],
  ['engine', 2, { engine: wear.engine }],
  ['gearbox', 3, { gearbox: wear.gearbox }],
  // Worse than any of the Holdout car's, so one corner stands out by itself.
  ['wheel', -1, { front_wheel_near: 0.95 }],
  ['shaft', -2, { prop_shaft: 1 }],
  ['donor', -3],
];

/** Where the run is marked, a hundred metres apart. */
const marks = [20, 120];

export default {
  layouts: [
    {
      id: 'vehicleConditionLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -48, z0: -64, x1: 272, z1: 64 },
      ground,
      // A ridge across every lane, since a round hill would be lower and lean sideways in the outer ones.
      terrain: [
        {
          kind: 'ridge',
          points: [
            [195, -56],
            [195, 56],
          ],
          width: 45,
          rise: 6,
        },
      ],
      buildings: [],
      // The marks come first, so they show over the hard ground. Its round end stops short of the hill, which stays
      // grass and so slopes: hard ground would leave it in square steps.
      tracks: [
        ...marks.map((x) => ({
          points: [
            [x, -28],
            [x, 28],
          ],
          width: 1,
          surface: 'dirt',
        })),
        {
          points: [
            [-8, 0],
            [115, 0],
          ],
          width: 64,
          surface: 'asphalt',
        },
        // Grass again over the hill: the site's noise keeps off a track, so every lane gets the same climb
        // (`packages/engine/src/core/authoredTerrainEvaluator.ts`, `createAuthoredGround`).
        {
          points: [
            [115, 0],
            [272, 0],
          ],
          width: 64,
          surface: 'grass',
        },
      ],
      woodlands: [],
      // Facing north puts each nose along world +x and its driver's side towards -z, where the player starts.
      vehicles: lanes.map(([key, lane, worn]) => ({
        blueprint,
        placementKey: `vehicleConditionLook.${key}`,
        position: [0, top, lane * LANE_METRES],
        facing: 'n',
        liquids: fuel,
        ...(worn && { wear: worn }),
      })),
      actors: [],
      player: { position: [0, top, -2.25], bearing: 180 },
    },
  ],
};
