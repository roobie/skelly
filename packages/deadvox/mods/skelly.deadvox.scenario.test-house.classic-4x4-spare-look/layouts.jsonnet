local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
// The look's whole scene: the classic 4×4 in the open south of the garden wall, its spare wheel stowed in the carrier
// on the load space's wall. Facing north puts its nose along world +x, so the tester stands behind it, facing the
// tailgate the spare is reached through.
local at = [-8, 21, 17];
{
  layouts: [layout + {
    id: 'testHouseClassic4x4SpareLook',
    actors: [],
    vehicles: layout.vehicles + [
      { blueprint: 'classic_4x4', placementKey: 'testHouse.classic-4x4-spare-look', position: at, facing: 'n' },
    ],
    // An empty slot row lets the bearing apply; the spawn otherwise turns to the newest showroom prop.
    player: { position: [at[0] - 5, 21, at[2]], bearing: 90 },
    showroom: layout.showroom + { slots: [] },
  }],
}
