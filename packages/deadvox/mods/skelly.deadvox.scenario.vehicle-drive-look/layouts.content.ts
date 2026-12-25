// The vehicle drive look's fixture site: a petrol hatchback on open ground with the tester at its driver's door, and a
// cargo truck across from it, whose cab has pedals and a speedometer that move.
const ground = 20.5;
const top = ground + 0.5;

export default {
  layouts: [
    {
      id: 'vehicleDriveLook',
      demo: true,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -100, z0: -100, x1: 100, z1: 100 },
      ground,
      terrain: [],
      buildings: [],
      tracks: [],
      woodlands: [],
      // Facing north puts the nose along world +x, with the whole site ahead of it to turn in.
      vehicles: [
        {
          blueprint: 'hatchback',
          placementKey: 'vehicleDriveLook.car',
          position: [0, top, 0],
          facing: 'n',
          liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 20_000_000 } },
        },
        // Its driver's side, the far one, faces the tester.
        {
          blueprint: 'military_cargo_truck',
          placementKey: 'vehicleDriveLook.truck',
          position: [0, top, 8],
          facing: 'n',
          liquids: { fuel_tank: { liquid: 'diesel', volumeMicrolitres: 100_000_000 } },
        },
      ],
      actors: [],
      // Beside the driver's door, clear of its swing, facing it: a car facing north has its driver's side towards +z.
      player: { position: [0, top, 2.25], bearing: 0 },
    },
  ],
};
