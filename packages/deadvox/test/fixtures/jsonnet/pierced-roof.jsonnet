// A work site whose ground room holds a thing taller than the room, under its roof.
local kit = import '../../../mods/skelly.deadvox.work-sites/site-kit.libsonnet';
local site = kit.site({
  id: 'fixture_pierced_roof',
  brief: 'fixture_brief',
  usage: ['Industrial'],
  tier: 'Tier1',
  styles: ['work_site_block'],
  legend: { B: { thing: { furniture: 'site_scaffold_bay' }, tall: 6 } },
  storeys: [
    { id: 'ground', rooms: { hall: [2, 2] }, plan: [
      '##########',
      '#........#',
      '#........#',
      '#.BBBB...#',
      '#.BBBB...#',
      '##########',
    ] },
  ],
  entrance: [2, 2],
});
{ mapPieces: site.mapPieces, mapAssemblies: [site.assembly] }
