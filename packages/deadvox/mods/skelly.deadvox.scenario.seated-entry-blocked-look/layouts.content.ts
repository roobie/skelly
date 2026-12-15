// A hatchback with a crowbar stowed across its driver's doorway, on open ground facing north, which puts its driver's
// seat and door on its higher-z side, and the player on foot outside that door with the door open.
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
          blueprint: 'hatchback_doorway_kit',
          placementKey: 'seatedEntryBlockedLook.car',
          position: [0, top, 12],
          facing: 'n',
          open: ['front_door_near'],
        },
      ],
      actors: [],
      // Facing the driver's door, within reach of the seat.
      player: { position: [0.2, top, 13.6], bearing: 0 },
    },
  ],
};
