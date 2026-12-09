local site = import 'holdout-site.libsonnet';
{
  scenarios: [site.scenario(site.waveDay)],
  mapStyles: [site.plant.mapStyle],
  mapPieces: [site.plant.plantHall, site.plant.floodlightPad, site.plant.storesRacking],
  mapAssemblies: [site.plant.plant, site.home, site.plant.stores],
  mapPools: site.destinations.pools,
  starts: [site.start],
}
