local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local cylinder = (import 'packages/skelly-assets/built/skelly.firearms/gungen/revolver.model.json').gun.revolver;
{
  starts: [kit.fixture + {
    id: 'stancelook', site: 'testHouseStanceLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      {
        id: 'revolver', item: 'revolver_357', condition: 1,
        cylinder: { chambers: std.repeat([{ state: 'round', roundType: 'cartridge_357_h_magnum' }], cylinder.chambers), aligned: 0, open: false, cocked: false },
        destination: { kind: 'hand', role: 'dominant' },
      },
      { id: 'rounds', item: 'cartridge_357_h_magnum', count: 50, destination: { kind: 'pocket', parent: 'jeans', pocket: 1 } },
    ],
  }],
}
