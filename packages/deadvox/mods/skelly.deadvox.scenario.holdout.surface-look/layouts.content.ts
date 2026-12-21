// Fixed regions keep both steps within earshot of the start on every seed. The overlook exercises the relief rules.
const rectangle = (x0: number, z0: number, x1: number, z1: number) => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
export default {
  layouts: [
    {
      id: 'holdout_surface_look',
      demo: true,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      bounds: { x0: -24, z0: -24, x1: 24, z1: 16 },
      ground: 21,
      terrain: [
        { kind: 'basin', centre: [-9, 0], radii: [6, 5], depth: 2 },
        { kind: 'hill', centre: [0, -13], radii: [7, 7], rise: 2 },
      ],
      water: [{ level: 21, polygon: rectangle(-15, -5, -3, 5), shore: 1 }],
      tracks: [
        {
          points: [
            [-20, -6],
            [20, -6],
          ],
          width: 2,
          surface: 'asphalt',
        },
      ],
      buildings: [{ template: 'rural_plot_privy', position: [6, 21, -3], rotation: 0 }],
      yards: [{ x0: 5, z0: -4, x1: 10, z1: 1 }],
      player: { position: [0, 21.5, 2], bearing: 0 },
      actors: [],
      woodlands: [
        { profile: 'wetland', polygon: rectangle(-20, -12, 0, 1) },
        { profile: 'heath', polygon: rectangle(0, -12, 20, 1) },
        { profile: 'rock', polygon: rectangle(-4, -17, 4, -9) },
      ],
    },
  ],
};
