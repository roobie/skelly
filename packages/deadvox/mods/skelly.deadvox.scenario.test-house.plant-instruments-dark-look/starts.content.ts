import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'plantinstrumentsdarklook',
        site: 'plantInstrumentsDarkLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      }),
    ),
  ],
};
