local site = import 'holdout-site.libsonnet';
{
  scenarios: [site.scenario(site.waveDay)],
  templates: site.militaryComplex.templates,
  mapStyles: [site.plant.mapStyle] + site.militaryComplex.mapStyles,
  roadProfiles: site.militaryComplex.roadProfiles,
  mapPieces: [site.plant.plantHall, site.plant.floodlightPad, site.plant.storesRacking] + site.militaryComplex.mapPieces,
  mapAssemblies: [site.plant.plant, site.home, site.plant.stores] + site.militaryComplex.mapAssemblies,
  mapPools: site.destinations.pools,
  starts: [site.start],
}
