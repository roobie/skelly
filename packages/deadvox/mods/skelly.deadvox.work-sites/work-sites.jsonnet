local kit = import 'site-kit.libsonnet';
local construction = import 'construction.libsonnet';
local families = [
  import 'shared-briefs.libsonnet',
  construction,
  import 'military.libsonnet',
  import 'medical.libsonnet',
  import 'laboratory.libsonnet',
  import 'industry.libsonnet',
];
local sites = std.flattenArrays([family.sites for family in families]);
local briefs = std.flattenArrays([family.briefs for family in families]);
local briefStyles = { [brief.id]: brief.styles for brief in briefs };
// A site is built only in styles its brief allows.
local offBrief = [
  site.assembly.id
  for site in sites
  if std.setDiff(std.set(site.styles), std.set(briefStyles[site.assembly.brief])) != []
];
assert offBrief == [] : 'work sites built in a style their brief does not allow: %s' % std.join(', ', offBrief);
{
  mapStyles: [
    kit.style('work_site_brick', 'brick'),
    kit.style('work_site_block', 'concrete'),
    kit.style('work_site_render', 'plaster'),
    kit.style('work_site_sheet', 'galvanized', 'galvanized'),
    kit.style('work_site_timber', 'plank_wall'),
  ],
  buildingBriefs: briefs,
  mapPieces: std.flattenArrays([site.mapPieces for site in sites]),
  mapAssemblies: std.flattenArrays([site.mapAssemblies for site in sites]),
}
