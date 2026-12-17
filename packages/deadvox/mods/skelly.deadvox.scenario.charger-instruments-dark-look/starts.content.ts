import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'charger_instruments_dark_look',
        site: 'charger_instruments_look',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
        switches: [{ furniture: 'charger_look_charger', at: [8, 43, 0], enabled: false }],
      }),
    ),
  ],
};
