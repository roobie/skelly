local layout = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
// The look's whole scene: the fire engine in the open south of the garden wall with every locker shutter up, so the
// kit hung in its lockers is in view; the tester stands off its near side, facing the mid locker.
local at = [-8, 21, 17];
local lockers = ['fore', 'mid', 'wheel', 'aft'];
{
  layouts: [layout + {
    id: 'testHouseFireEngineKitLook',
    actors: [],
    vehicles: layout.vehicles + [
      {
        blueprint: 'fire_engine',
        placementKey: 'testHouse.fire-engine-kit-look',
        position: at,
        facing: 'n',
        open: ['locker_shutter_%s_%s' % [locker, side] for locker in lockers for side in ['near', 'far']],
      },
    ],
    // An empty slot row lets the bearing apply; the spawn otherwise turns to the newest showroom prop.
    player: { position: [at[0] - 1, 21, at[2] + 3.5], bearing: 0 },
    showroom: layout.showroom + { slots: [] },
  }],
}
