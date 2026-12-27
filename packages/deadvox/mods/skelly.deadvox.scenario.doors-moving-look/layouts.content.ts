// The doors-on-the-move look's fixture site: one saloon on open ground with a straight run ahead. A post stands beside
// the run where the shut car passes it and its open driver's door does not, and further on a wall stands as close along
// the same side.
const ground = 20.5;
const top = ground + 0.5;
// Facing north puts the nose along world +x and the saloon's driver's side towards -z. Both stand with their near face
// between the saloon's door mirror and the edge of its open driver's door.
const beside = -2;

export default {
  layouts: [
    {
      id: 'doorsMovingLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -100, z0: -100, x1: 100, z1: 100 },
      ground,
      terrain: [],
      buildings: [
        { template: 'doors_moving_look_post', position: [14, ground, beside], rotation: 0 },
        { template: 'doors_moving_look_wall', position: [26, ground, beside], rotation: 0 },
      ],
      tracks: [],
      woodlands: [],
      vehicles: [
        {
          blueprint: 'saloon',
          placementKey: 'doorsMovingLook.car',
          position: [0, top, 0],
          facing: 'n',
          liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30_000_000 } },
        },
      ],
      actors: [],
      // Beside the driver's door and clear of its swing, facing it.
      player: { position: [0.5, top, -2.6], bearing: 180 },
    },
  ],
};
