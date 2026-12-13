import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export const glassStart = (site: string) => ({
  starts: [
    notSiteDefault(fixture({ id: `${site.toLowerCase()}look`, site, startTimeGameTimeOfDay: day.noonGameTimeOfDay })),
  ],
});

export default glassStart('glassFooting');
