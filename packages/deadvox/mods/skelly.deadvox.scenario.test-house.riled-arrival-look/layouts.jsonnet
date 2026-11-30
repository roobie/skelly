local calm = (import '../skelly.deadvox.scenario.test-house.calm-horde-look/layouts.jsonnet').layouts[0];
{
  layouts: [calm + {
    id: 'testHouseRiledArrivalLook',
    hordes: [{ id: 'arrival_wave', position: [2, 21, 7], releaseTarget: [2, 21, 3] }],
    player: { position: [2, 21, 3], bearing: 180 },
  }],
}
