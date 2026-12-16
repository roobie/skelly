import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'lampcrowdlook',
      site: 'testHouseLampCrowdLook',
      startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
      // The ceiling rooms' own generator, so their strip lights are lit for the measurement.
      switches: [{ furniture: 'fuel_generator', at: [-74, 42, -78], enabled: true }],
      fixtureShadowMeasurement: {
        warmupFrames: 30,
        sampleFrames: 120,
        poses: [
          { id: 'crowded_room', crowd: 'near', position: [-30, 21, -30], yaw: 0, pitch: 0.15 },
          { id: 'empty_room', crowd: 'out-of-reach', position: [-14, 21, -30], yaw: 0, pitch: 0.15 },
        ],
      },
      kit: [
        ...fixtureBase.kit,
        { id: 'heldlamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'dominant' } },
        { id: 'droplamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'off' } },
        { id: 'cuttingtool', item: 'machete', destination: { kind: 'pile', pos: [6, 42, -30] } },
      ],
    }),
  ],
};
