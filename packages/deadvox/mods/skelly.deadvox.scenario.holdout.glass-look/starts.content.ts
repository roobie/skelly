import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: ['glassFooting', 'glassCrowd', 'glassControl'].map((site) =>
    notSiteDefault(fixture({ id: `${site.toLowerCase()}look`, site, startTimeGameTimeOfDay: day.noonGameTimeOfDay })),
  ),
};
