local kit = import 'site-kit.libsonnet';
local construction = import 'construction.libsonnet';
local families = [
  import 'shared-briefs.libsonnet',
  construction,
  import 'military.libsonnet',
  import 'medical.libsonnet',
  import 'industry.libsonnet',
];
local sites = std.flattenArrays([family.sites for family in families]);
{
  mapStyles: [
    kit.style('work_site_brick', 'brick'),
    kit.style('work_site_block', 'concrete'),
    kit.style('work_site_render', 'plaster'),
    kit.style('work_site_sheet', 'galvanized', 'galvanized'),
    kit.style('work_site_timber', 'plank_wall'),
  ],
  buildingBriefs: std.flattenArrays([family.briefs for family in families]),
  mapPieces: std.flattenArrays([site.mapPieces for site in sites]),
  mapAssemblies: [site.assembly for site in sites],
}
