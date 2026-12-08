// A work site whose flight climbs to an upper storey left open round a railed well: the landing has a roof and no walls.
local kit = import '../../../mods/skelly.deadvox.work-sites/site-kit.libsonnet';
local site = kit.site({
  id: 'fixture_open_stair_head',
  brief: 'fixture_brief',
  usage: ['Industrial'],
  tier: 'Tier1',
  styles: ['work_site_block'],
  storeys: [
    { id: 'ground', stair: { climb: 'e' }, rooms: { hall: [2, 2] }, plan: [
      '##########',
      '#........#',
      '#........#',
      '#._ssssss#',
      '#._ssssss#',
      '##########',
    ] },
    { id: 'upper', legend: { r: { block: 'walls', role: 'shell', tall: 2 } }, plan: [
      '##########',
      '#********#',
      '#*rrrrrr*#',
      '#*rsssss_#',
      '#*rsssss_#',
      '##########',
    ] },
  ],
  entrance: [2, 2],
});
{ mapPieces: site.mapPieces, mapAssemblies: [site.assembly] }
