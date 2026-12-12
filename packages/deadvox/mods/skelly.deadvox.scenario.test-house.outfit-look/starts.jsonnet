local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local shotgun = (import 'packages/skelly-assets/built/skelly.firearms/gungen/shotgun_pump.model.json').gun;
local buckshot = 'shell_12_gauge_00_buck';
// The tester kills the neighbours to search their bodies, so the shotgun starts loaded with shells to spare.
{
  starts: [kit.fixture + {
    id: 'outfitlook',
    site: 'testHouseOutfitLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      {
        id: 'shotgun', item: 'pump_shotgun', condition: 1,
        tube: std.repeat([buckshot], shotgun.internalMagazine.capacity),
        destination: { kind: 'hand', role: 'dominant' },
      },
      { id: 'buckshot', item: buckshot, count: 24, destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
    ],
  }],
}
