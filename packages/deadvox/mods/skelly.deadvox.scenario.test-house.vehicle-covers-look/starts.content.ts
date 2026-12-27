import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

// The tools lie at the tester's feet, so fitting the spare needs no search.
export default {
  starts: [
    fixture({
      id: 'vehiclecoverslook',
      site: 'testHouseVehicleCoversLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      // Less ground to mesh and stream, so the look loads quickly.
      viewRadiusM: 64,
      kit: [
        ...fixtureBase.kit,
        { id: 'wrench', item: 'wrench', destination: { kind: 'pile', pos: [-32, 42, 25] } },
        { id: 'jack', item: 'scissor_jack', destination: { kind: 'pile', pos: [-32, 42, 25] } },
      ],
    }),
  ],
};
