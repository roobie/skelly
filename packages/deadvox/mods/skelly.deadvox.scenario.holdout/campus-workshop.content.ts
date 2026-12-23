// The research campus's workshop: the work sites' machine shop with its sheet stack left bare, because the campus stands
// in every run and supply comes from loot; see `packages/deadvox/docs/holdout.md`, "Supplies and progression".
import { machineShop } from '../skelly.deadvox.work-sites/industry.ts';
import { thing } from '../skelly.deadvox.work-sites/things.ts';

const workshop = machineShop('campus_machine_shop', ['work_site_block'], thing('sheet_metal_stack', 1));

export default {
  furniture: workshop.furniture,
  mapPieces: workshop.mapPieces,
  mapAssemblies: workshop.mapAssemblies,
};
