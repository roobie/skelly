import * as construction from './construction.ts';
import * as industry from './industry.ts';
import * as laboratory from './laboratory.ts';
import * as medical from './medical.ts';
import * as military from './military.ts';
import * as sharedBriefs from './shared-briefs.ts';
import * as kit from './site-kit.ts';

const sites = [
  ...sharedBriefs.sites,
  ...construction.sites,
  ...military.sites,
  ...medical.sites,
  ...laboratory.sites,
  ...industry.sites,
];
const briefs = [
  ...sharedBriefs.briefs,
  ...construction.briefs,
  ...military.briefs,
  ...medical.briefs,
  ...laboratory.briefs,
  ...industry.briefs,
];
const briefStyles = new Map(briefs.map((brief) => [brief.id, new Set(brief.styles)]));
// A site is built only in styles its brief allows.
const offBrief = sites
  .filter((site) => {
    const allowed = briefStyles.get(site.assembly.brief ?? '');
    if (allowed === undefined) {
      throw new Error(`work site ${site.assembly.id} answers no brief`);
    }
    return site.styles.some((style) => !allowed.has(style));
  })
  .map((site) => site.assembly.id);
if (offBrief.length > 0) {
  throw new Error(`work sites built in a style their brief does not allow: ${offBrief.join(', ')}`);
}

export default {
  mapStyles: [
    kit.style('work_site_brick', 'brick'),
    kit.style('work_site_block', 'concrete'),
    kit.style('work_site_render', 'plaster'),
    kit.style('work_site_sheet', 'galvanized', 'galvanized'),
    kit.style('work_site_timber', 'plank_wall'),
  ],
  furniture: sites.flatMap((site) => site.furniture),
  buildingBriefs: briefs,
  mapPieces: sites.flatMap((site) => site.mapPieces),
  mapAssemblies: sites.flatMap((site) => site.mapAssemblies),
};
