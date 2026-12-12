import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The held rag makes the stock-only refusal available immediately.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'bulkstocklook',
        site: 'testHouseBulkStock',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'refused_stock', item: 'rag', destination: { kind: 'hand', role: 'dominant' } },
        ],
      }),
    ),
  ],
};
