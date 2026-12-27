// The part wear look's fixture site: five saloons side by side from pristine to ruined, loose parts of each condition
// in front of them, two cargo trucks behind, a tactical vehicle and a crane truck, two ruined cars of other colours,
// and a mixed pair of saloons set apart from the ordered row.
import truck from '../../../mods/skelly.ground-vehicles/military-truck.json' with { type: 'json' };
import vehicles from '../../../mods/skelly.ground-vehicles/vehicles.json' with { type: 'json' };

const ground = 21;

const fittingsOf = (blueprint: string): readonly string[] => {
  const found = [...vehicles.vehicleBlueprints, ...truck.vehicleBlueprints].find(({ id }) => id === blueprint);
  if (found === undefined) {
    throw new Error(`no ${blueprint}`);
  }
  return found.fittings.map(({ id }) => id);
};

/** Every part of the build worn by `share` of its durability; nothing for a factory one. */
const worn = (blueprint: string, share: number) =>
  share === 0 ? {} : { wear: Object.fromEntries(fittingsOf(blueprint).map((fitting) => [fitting, share])) };

/** Parts of the build worn unevenly, as a car put together from several would be. */
const mixed = (blueprint: string, among: readonly number[]) => ({
  wear: Object.fromEntries(
    fittingsOf(blueprint).map((fitting, index) => [fitting, among[index % among.length]!] as const),
  ),
});

const parked = (blueprint: string, key: string, x: number, z: number) => ({
  blueprint,
  placementKey: `partWearLook.${key}`,
  // Its wheels stand on the hardstand, half a metre above the ground.
  position: [x, ground + 0.5, z],
  facing: 'e',
});

/** The share worn that puts a part in each condition band, pristine first. */
const shares = [0, 0.25, 0.55, 0.8, 0.95];

export default {
  layouts: [
    {
      id: 'partWearLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -32, z0: -40, x1: 56, z1: 64 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [13, -10],
            [13, 36],
          ],
          width: 40,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      buildings: [],
      vehicles: [
        ...shares.map((share, index) => ({
          ...parked('saloon', `saloon${index}`, 8, -14 + index * 6),
          ...worn('saloon', share),
        })),
        { ...parked('saloon', 'mixedLow', 8, 22), ...mixed('saloon', [0.55, 0.25, 0.8]) },
        { ...parked('saloon', 'mixedHigh', 8, 28), ...mixed('saloon', [0.8, 0.55, 0.95]) },
        { ...parked('muscle_car', 'muscle', 8, 34), ...worn('muscle_car', 0.95) },
        { ...parked('police_car', 'police', 8, 40), ...worn('police_car', 0.95) },
        { ...parked('military_cargo_truck', 'truckUsual', 28, -8), ...worn('military_cargo_truck', 0.75) },
        { ...parked('military_cargo_truck', 'truckSevere', 28, 2), ...worn('military_cargo_truck', 0.92) },
        { ...parked('light_tactical_vehicle', 'tactical', 28, 12), ...worn('light_tactical_vehicle', 0.8) },
        { ...parked('hoist', 'crane', 28, 22), ...worn('hoist', 0.8) },
      ],
      // In the sun, the loose parts between them and the row.
      player: { position: [20, ground + 0.5, -2], bearing: 270 },
      actors: [],
    },
  ],
};
