import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'wearslotslook',
        site: 'testHouse',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'survey_pack', item: 'fixture_survey_pack', condition: 1, destination: { kind: 'worn' } },
          { id: 'hidden_harness', item: 'fixture_hidden_harness', condition: 1, destination: { kind: 'worn' } },
          { id: 'pack_beans', item: 'canned_beans', destination: { kind: 'pocket', parent: 'survey_pack', pocket: 0 } },
        ],
      }),
    ),
  ],
};
