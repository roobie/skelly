// The metalworks the industrial estate stands, the work sites' own with its sheet bearers emptied: a visit adds chances
// to find supplies without guaranteeing more sheet metal. The estate's plan is `holdout-industrial-estate.libsonnet`.
import { metalworks } from '../skelly.deadvox.work-sites/industry.ts';
import { thing } from '../skelly.deadvox.work-sites/things.ts';

const works = metalworks('estate_metalworks', ['work_site_brick'], thing('sheet_metal_stack', 1));

export default { furniture: works.furniture, mapPieces: works.mapPieces, mapAssemblies: works.mapAssemblies };
