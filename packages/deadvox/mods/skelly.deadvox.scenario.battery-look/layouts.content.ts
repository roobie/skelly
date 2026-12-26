// The battery look's fixture site: a saloon whose battery is flat beside a 4x4 whose battery is good, and a tactical
// vehicle, whose bonnet has no hinge, on a hardstand in front of the player.
const ground = 20.5;
const top = ground + 0.5;
const tank = { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 20_000_000 } };
// Noses toward the player.
const parked = (blueprint: string, z: number) => ({
  blueprint,
  placementKey: `batteryLook.${blueprint}`,
  position: [0, top, z],
  facing: 'n',
});

export default {
  layouts: [
    {
      id: 'batteryLook',
      demo: true,
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -32, z0: -32, x1: 40, z1: 40 },
      ground,
      terrain: [],
      tracks: [
        {
          points: [
            [-10, 6],
            [12, 6],
          ],
          width: 22,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      buildings: [],
      vehicles: [
        parked('light_tactical_vehicle', 0),
        { ...parked('classic_4x4', 7), liquids: tank },
        { ...parked('saloon', 13), liquids: tank, charge: { battery: 0 } },
      ],
      actors: [],
      player: { position: [9, top, 9], bearing: 270 },
    },
  ],
};
