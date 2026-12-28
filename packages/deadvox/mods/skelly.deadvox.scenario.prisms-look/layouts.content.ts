// The periscope look's fixture site. The tracked fighting vehicle stands on a lane, nose along world +x, so its driver's
// left is -z. Ahead of it lie marks across the lane, a low kerb under the left track, a gap little wider than the
// vehicle, a bend to the left and a junction with a marker of its own colour at each arm and a wall beyond.
const ground = 20.5;
const top = ground + 0.5;

const building = (name: string, x: number, z: number) => ({
  template: `prisms_look_${name}`,
  position: [x, ground, z],
  rotation: 0,
});

export default {
  layouts: [
    {
      id: 'prismsLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -32, z0: -80, x1: 96, z1: 32 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-12, 0],
            [36, 0],
            [44, -2],
            [51, -8],
            [54, -16],
            [54, -52],
          ],
          width: 8,
          surface: 'asphalt',
        },
        {
          points: [
            [34, -32],
            [76, -32],
          ],
          width: 8,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      buildings: [
        // Marks five, ten and twenty metres past the nose.
        building('mark', 8.5, -4),
        building('mark', 13.5, -4),
        building('mark', 23.5, -4),
        // Under the left track.
        building('kerb', 17, -1.5),
        building('gatepost', 30, -4),
        building('gatepost', 30, 2),
        // Beside each arm of the junction, a marker of its own.
        building('near_arm', 59, -24),
        building('left_arm', 43, -27),
        building('right_arm', 63, -39),
        building('far_arm', 48, -43),
        building('wall', 50, -53),
      ],
      vehicles: [
        {
          blueprint: 'prisms_look_tracked',
          placementKey: 'prismsLook.tracked',
          position: [0, top, 0],
          facing: 'n',
          liquids: { fuel_tank_near: { liquid: 'diesel', volumeMicrolitres: 100_000_000 } },
        },
      ],
      actors: [{ type: 'shambler', position: [70, top, -32] }],
      player: { position: [-8, top, 6], bearing: 90 },
    },
  ],
};
