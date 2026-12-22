// A 4x4 facing north, which puts its driver's seat and door on its lower-z side, with a wall too close beside that
// door to get out onto, so the far door is the way out. No body fits between them beside the seat, so the player starts
// at the wall's end. The seat is below a standing eye, which a start cannot tilt down, so the start faces it level.
const ground = 20.5;
const top = ground + 0.5;

export default {
  layouts: [
    {
      id: 'seatedExitBlockedLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -30, z0: -30, x1: 30, z1: 30 },
      ground,
      terrain: [],
      buildings: [{ template: 'seated_exit_blocked_look_wall', position: [-1.5, ground, 10], rotation: 0 }],
      tracks: [],
      woodlands: [],
      vehicles: [
        {
          blueprint: 'classic_4x4',
          placementKey: 'seatedExitBlockedLook.car',
          position: [0, top, 12],
          facing: 'n',
          open: ['front_door_far'],
        },
      ],
      actors: [],
      // Facing the driver's seat through its open door, within reach, clear of the cells the 4x4 stands in.
      player: { position: [1.4, top, 10.6], bearing: 237 },
    },
  ],
};
