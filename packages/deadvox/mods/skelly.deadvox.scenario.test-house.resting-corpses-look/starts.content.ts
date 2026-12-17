import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';
import { site } from './layouts.content.ts';

export default {
  starts: [
    fixture({
      id: 'restingcorpseslook',
      site,
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      // The sledgehammer shoves the desk off its spot; the other supports go with the debug build tools. It rides in the
      // pack with empty hands, so the first view is clear until the tester takes it out.
      kit: [
        ...fixtureBase.kit,
        { id: 'pack', item: 'hiking_backpack', condition: 1, destination: { kind: 'worn' } },
        {
          id: 'sledgehammer',
          item: 'sledgehammer',
          condition: 1,
          destination: { kind: 'pocket', parent: 'pack', pocket: 0 },
        },
      ],
    }),
  ],
};
