// The vehicle locks look's fixture site: two cab-over field cars side by side, each standing with one front wheel and the
// rear wheel diagonally across from it over a hollow, so their open axles spin; hard ground ahead to turn on.
const ground = 20.5;
const top = ground + 0.5;

/** How far apart the two lanes are, so the second car is a fresh try at the same ground. */
const LANE_METRES = 8;
const lanes = [0, LANE_METRES];

/** What stands on the deck is a block above the ground; see `templates.content.ts`, `crossed`. */
const deck = top + 0.5;

export default {
  layouts: [
    {
      id: 'vehicleLocksLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -64, z0: -64, x1: 96, z1: 64 },
      ground,
      terrain: [],
      buildings: lanes.map((lane) => ({
        template: 'vehicle_locks_look_crossed',
        position: [-4, ground, lane - 2],
        rotation: 0,
      })),
      tracks: [
        // Dirt lanes, so the way through the holes reads apart from the grass round them.
        ...lanes.map((lane) => ({
          points: [
            [-6, lane],
            [8, lane],
          ],
          width: 6,
          surface: 'dirt',
        })),
        {
          points: [
            [10, LANE_METRES / 2],
            [40, LANE_METRES / 2],
          ],
          width: 32,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      vehicles: lanes.map((lane, index) => ({
        blueprint: 'cab_over_field_car',
        placementKey: `vehicleLocksLook.car${index}`,
        position: [0, deck, lane],
        facing: 'n',
        liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30_000_000 } },
      })),
      actors: [],
      player: { position: [1, deck, -1.75], bearing: 180 },
    },
  ],
};
