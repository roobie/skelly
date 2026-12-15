import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';
import { site } from './layouts.content.ts';

export default {
  starts: [
    fixture({
      id: 'restingcorpseslook',
      site,
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      // The sledgehammer shoves the desk off its spot; the other supports go with the debug build tools.
      kit: [
        ...fixtureBase.kit,
        { id: 'sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      ],
    }),
  ],
};
