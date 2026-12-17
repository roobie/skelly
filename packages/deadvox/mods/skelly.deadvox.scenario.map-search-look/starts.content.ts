import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({ id: 'mapsearchlook', site: 'mapSearchLook', startTimeGameTimeOfDay: day.noonGameTimeOfDay }),
    ),
  ],
};
