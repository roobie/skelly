import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'blastlook',
      site: 'testHouseBlastLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'frag_grenade', item: 'frag_grenade', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      ],
    }),
  ],
};
