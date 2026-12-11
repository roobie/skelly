// A work site whose room anchor names a cell against the wall, so the body standing at its corner would meet the wall.
import type { SiteSpec } from '../../../mods/skelly.deadvox.work-sites/site-kit.ts';

export const spec: SiteSpec = {
  id: 'fixture_wall_side_anchor',
  brief: 'fixture_brief',
  usage: ['Industrial'],
  tier: 'Tier1',
  styles: ['work_site_block'],
  storeys: [{ id: 'ground', rooms: { hall: [1, 1] }, plan: ['######', '#____#', '#____#', '#____#', '######'] }],
  entrance: [2, 2],
};
