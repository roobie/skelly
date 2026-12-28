// Two saloons side by side, each at the start of the same course: a shallow rough patch, a deeper one, a bend away
// from the other lane and a long straight. The shipped saloon takes the right lane and the stiff one the left.
const ground = 20.5;
const top = ground + 0.5;
const lane = 8;

const saloons = [
  { blueprint: 'saloon_stiff_springs', key: 'stiff', side: -1 },
  { blueprint: 'saloon', key: 'soft', side: 1 },
];

/** A patch under a lane, `from` metres ahead of its parked car, at the lane's level so its lot is the lane itself. */
const patch = (template: string, side: number, from: number) => ({
  template,
  position: [from, ground, side * lane - 3],
  rotation: 0,
});

export default {
  layouts: [
    {
      id: 'softSpringsLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -24, z0: -96, x1: 88, z1: 96 },
      ground,
      terrain: [],
      buildings: saloons.flatMap(({ side }) => [
        patch('soft_springs_look_shallow', side, 4),
        patch('soft_springs_look_deep', side, 22),
      ]),
      tracks: saloons.flatMap(({ side }) => [
        // Dirt where the ground is rough, since only a ramped block eases its steps.
        {
          points: [
            [-6, side * lane],
            [36, side * lane],
          ],
          width: 14,
          surface: 'dirt',
        },
        {
          points: [
            [36, side * lane],
            [52, side * lane],
            [60, side * (lane + 4)],
            [64, side * (lane + 14)],
            [64, side * 88],
          ],
          width: 10,
          surface: 'asphalt',
        },
      ]),
      woodlands: [],
      vehicles: saloons.map(({ blueprint, key, side }) => ({
        blueprint,
        placementKey: `softSpringsLook.${key}`,
        position: [0, top, side * lane],
        facing: 'n',
        liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30_000_000 } },
      })),
      actors: [],
      // Far enough back to see both cars and the start of both lanes.
      player: { position: [-12, top, 0], bearing: 90 },
    },
  ],
};
