// The last drops look's fixture site: a cab-over 4x4 nearly out of petrol on flat open ground, with the tester at its
// driver's door. It is the 4x4 that carries its own jerry can, so the can is at hand wherever the car stops. The other
// vehicles are for taking stowed kit by aim and for judging how fast doors swing.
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
        // Behind the tester and clear of the drive: a fire engine with one locker open on the tools it carries, and
        // beyond it a troop carrier, whose ramp is the armoured kind of door.
        {
          blueprint: 'fire_engine',
          placementKey: 'lastDropsLook.engine',
          position: [-80, top, -9],
          facing: 'n',
          open: ['locker_shutter_mid_near'],
        },
        { blueprint: 'apc', placementKey: 'lastDropsLook.carrier', position: [-93, top, -9], facing: 's' },
      ],
      actors: [],
      // Beside the driver's door facing it: a cab-over facing north has its driver's side towards -z.
      player: { position: [-78.6, top, -2.4], bearing: 180 },
    },
  ],
};
