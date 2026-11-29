local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
{
  layouts: [layout + {
    id: 'testHouseCalmHordeLook',
    hordes: [{ id: 'arrival_wave', position: [2, 21, 7], releaseTarget: [2, 21, 3] }],
    actors: [],
    player: { position: [2, 21, 3], bearing: 180 },
    showroom: layout.showroom + { slots: [] },
  }],
}
