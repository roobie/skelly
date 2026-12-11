local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'savedbodylook',
    site: 'testHouseSavedBodyLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [{
      id: 'revolver', item: 'revolver_357', condition: 1,
      cylinder: {
        chambers: [{ state: 'round', roundType: 'cartridge_357_h_magnum' } for _ in std.range(1, 6)],
        aligned: 0, open: false, cocked: true,
      },
      destination: { kind: 'hand', role: 'dominant' },
    }],
  }],
}
