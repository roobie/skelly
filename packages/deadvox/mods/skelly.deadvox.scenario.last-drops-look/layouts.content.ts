// The last drops look's fixture site: a cab-over 4x4 nearly out of petrol on flat open ground, with the tester at its
// driver's door. It is the 4x4 that carries its own jerry can, so the can is at hand wherever the car stops.
const ground = 20.5;
const top = ground + 0.5;

export default {
  layouts: [
    {
      id: 'lastDropsLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -100, z0: -100, x1: 150, z1: 100 },
      ground,
      terrain: [],
      buildings: [],
      tracks: [],
      woodlands: [],
      // Facing north puts the nose along world +x, with the whole site ahead of it to run dry in.
      vehicles: [
        {
          blueprint: 'cab_over_field_car',
          // Under the start's seed this placement's can is drawn nearly full.
          placementKey: 'lastDropsLook.ride',
          // Far back, so it rolls to a stop on the flat.
          position: [-80, top, 0],
          facing: 'n',
          // Some twenty seconds of driving.
          liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 80_000 } },
        },
      ],
      actors: [],
      // Beside the driver's door facing it: a cab-over facing north has its driver's side towards -z.
      player: { position: [-78.6, top, -2.4], bearing: 180 },
    },
  ],
};
