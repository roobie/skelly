// Open meadow with the two climbing roads north of the player, whose low ends face the player. Positions are metres,
// two blocks to the metre.
const ground = 20.5;
const bounds = { x0: -40, z0: -60, x1: 40, z1: 20 };

export default {
  layouts: [
    {
      id: 'vergeSpillLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds,
      ground,
      terrain: [],
      buildings: [{ template: 'verge_spill_look_roads', position: [-7.5, ground, -16], rotation: 0 }],
      tracks: [],
      // The meadow profile has no tree density, which also overrides the open ground's sparse trees.
      woodlands: [
        {
          polygon: [
            [bounds.x0, bounds.z0],
            [bounds.x1, bounds.z0],
            [bounds.x1, bounds.z1],
            [bounds.x0, bounds.z1],
          ],
          profile: 'meadow',
        },
      ],
      actors: [],
      // Bearing 0 faces north, up the roads.
      player: { position: [0, 21, 2], bearing: 0 },
    },
  ],
};
