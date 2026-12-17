import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({ id: 'mapstocklook', site: 'mapStockLook', startTimeGameTimeOfDay: day.noonGameTimeOfDay }),
    ),
  ],
};
