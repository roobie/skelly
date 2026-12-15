import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

// Support by eye: the post layout stands the tester beside a plank post holding a beam run and a floor, with every
// skill at its top level and a sledgehammer in hand, so the check is breaking the post, by blows or by the debug
// build tool, and watching what it held fall into rubble.
export default {
  starts: [
    fixture({
      id: 'supportlook',
      site: 'testHouseSupportLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      ],
    }),
  ],
};
