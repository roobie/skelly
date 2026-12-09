local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'lampcrowdlook', site: 'testHouseLampCrowdLook',
    startTimeGameTimeOfDay: kit.day.midnightGameTimeOfDay,
    // The ceiling rooms' own generator, so their strip lights are lit for the measurement.
    switchedOn: [{ furniture: 'fuel_generator', at: [-74, 42, -78] }],
    fixtureShadowMeasurement: {
      warmupFrames: 30, sampleFrames: 120,
      poses: [
        { id: 'crowded_room', crowd: 'near', position: [-30, 21, -30], yaw: 0, pitch: 0.15 },
        { id: 'empty_room', crowd: 'out-of-reach', position: [-14, 21, -30], yaw: 0, pitch: 0.15 },
      ],
    },
    kit: kit.fixture.kit + [
      { id: 'heldlamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'droplamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'off' } },
      { id: 'cuttingtool', item: 'machete', destination: { kind: 'pile', pos: [6, 42, -30] } },
    ],
  }],
}
