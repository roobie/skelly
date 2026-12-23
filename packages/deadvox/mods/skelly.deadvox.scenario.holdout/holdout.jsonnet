local site = import 'holdout-site.libsonnet';
{
  scenarios: [site.scenario(site.waves)],
  templates: site.perimeter.templates + site.militaryComplex.templates + site.researchCampus.templates,
  mapStyles: [site.plant.mapStyle] + site.perimeter.mapStyles,
  roadProfiles: site.roads.roadProfiles,
  mapPieces: [site.plant.plantHall, site.plant.floodlightPad, site.plant.yardToolsPad, site.plant.storesRacking] + site.perimeter.mapPieces,
  mapAssemblies: [site.plant.plant, site.home, site.plant.stores] + site.perimeter.mapAssemblies,
  mapPools: site.destinations.pools + site.researchCampus.pools,
  starts: [site.start],
}
