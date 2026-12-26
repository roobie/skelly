// The belly look's fixture site: a hatchback and the military cargo truck side by side on a hardstand in front of the
// player, and a second hatchback on the crown of a hill behind them. A parked build stands on a levelled lot, so the
// third car is driven off the crown to stand on the grade.
const ground = 20.5;
const top = ground + 0.5;
const hill = { kind: 'hill', centre: [30, -20], radii: [20, 14], rise: 3 };
// Facing north puts each nose along world +x: the flat pair stand side by side along z, and the crown's car looks down
// the hill's longer flank.
const parked = (blueprint: string, key: string, [x, y, z]: number[]) => ({
  blueprint,
  placementKey: `bellyLook.${key}`,
  position: [x, y, z],
  facing: 'n',
});

export default {
  layouts: [
    {
      id: 'bellyLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -32, z0: -48, x1: 72, z1: 32 },
      ground,
      terrain: [hill],
      tracks: [
        {
          points: [
            [-10, 2.5],
            [10, 2.5],
          ],
          width: 14,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      buildings: [],
      vehicles: [
        parked('hatchback', 'hatchback', [0, top, 0]),
        parked('military_cargo_truck', 'militaryCargoTruck', [0, top, 6]),
        {
          ...parked('hatchback', 'crownHatchback', [hill.centre[0]!, top + hill.rise, hill.centre[1]!]),
          liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 20_000_000 } },
        },
      ],
      actors: [],
      player: { position: [-6, top, 2.5], bearing: 90 },
    },
  ],
};
