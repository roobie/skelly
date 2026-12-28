import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export const towerStart = (id: string, site: string) => ({
  starts: [notSiteDefault(fixture({ id, site, startTimeGameTimeOfDay: day.noonGameTimeOfDay }))],
});

export default towerStart('towerladderfootlook', 'towerLadderFoot');
