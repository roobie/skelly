// A saloon with a kit stowed across its driver's doorway, on open ground facing north, which puts its driver's seat
// and door on its lower-z side, and the player on foot outside that door with the door open.
const ground = 20.5;
const top = ground + 0.5;

export default {
  layouts: [
    {
      id: 'seatedEntryBlockedLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -30, z0: -30, x1: 30, z1: 30 },
      ground,
      terrain: [],
      buildings: [],
      tracks: [],
      woodlands: [],
      vehicles: [
        {
          blueprint: 'saloon_doorway_kit',
          placementKey: 'seatedEntryBlockedLook.car',
          position: [0, top, 12],
          facing: 'n',
          open: ['front_door_far'],
        },
      ],
      actors: [],
      // Facing the driver's door, within reach of the seat.
      player: { position: [0.2, top, 10.4], bearing: 180 },
    },
  ],
};
