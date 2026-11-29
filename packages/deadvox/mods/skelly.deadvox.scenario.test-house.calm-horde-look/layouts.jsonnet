local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
{
  layouts: [layout + {
    id: 'testHouseCalmHordeLook',
    hordes: [{ id: 'calm_wall', position: [-1, 21, 7] }],
    actors: [],
    player: { position: [-5, 21, 7], bearing: 90 },
    showroom: layout.showroom + { slots: [] },
  }],
}
