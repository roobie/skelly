local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'lampcrowdlook', site: 'testHouseLampCrowdLook',
    startTimeGameTimeOfDay: kit.day.midnightGameTimeOfDay,
    kit: kit.fixture.kit + [
      { id: 'heldlamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'droplamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'off' } },
      { id: 'cuttingtool', item: 'machete', destination: { kind: 'pile', pos: [6, 42, -30] } },
    ],
  }],
}
