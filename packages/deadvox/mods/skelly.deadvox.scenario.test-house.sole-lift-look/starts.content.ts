import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Shod in the tallest-soled footwear deadvox bundles, so taking the boots off in third person shows the figure step down
// onto the bare foot (`packages/deadvox/DESIGN.md`, "Worn items seen").
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'soleliftlook',
        site: 'testHouse',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit.filter((entry) => entry.id !== 'sneakers'),
          { id: 'boots', item: 'rubber_boots', condition: 1, destination: { kind: 'worn' } },
        ],
      }),
    ),
  ],
};
