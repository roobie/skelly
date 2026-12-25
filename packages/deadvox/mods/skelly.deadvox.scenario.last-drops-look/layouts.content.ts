// The last drops look's fixture site: a 4x4 nearly out of petrol on flat open ground, with the tester at its driver's
// door.
const ground = 20.5;
const top = ground + 0.5;

export default {
  layouts: [
    {
      id: 'lastDropsLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -100, z0: -100, x1: 100, z1: 100 },
      ground,
      terrain: [],
      buildings: [],
      tracks: [],
      woodlands: [],
      // Facing north puts the nose along world +x, with the whole site ahead of it to run dry in.
      vehicles: [
        {
          blueprint: 'classic_4x4',
          placementKey: 'lastDropsLook.car',
          position: [0, top, 0],
          facing: 'n',
          // Under a minute of running, even at idle.
          liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 25_000 } },
        },
      ],
      actors: [],
      // Beside the driver's door facing it: a 4x4 facing north has its driver's side towards -z.
      player: { position: [-1.4, top, -2.4], bearing: 180 },
    },
  ],
};
