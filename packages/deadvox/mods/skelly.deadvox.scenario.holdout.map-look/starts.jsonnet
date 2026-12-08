local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// A sheet spans one world region, see `packages/engine/src/core/worldRegion.ts`, `WORLD_REGION_METRES`.
local regionMetres = 512;
local bounds = site.scenario(site.waveDay).bounds;
local sheets(lo, hi) = std.range(std.floor(lo / regionMetres), std.floor((hi - 1) / regionMetres));
local carried = [row.paperMap for row in site.start.kit if std.objectHas(row, 'paperMap')];
local signed(n) = if n < 0 then 'm%d' % -n else 'p%d' % n;
local pocket = { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 };
// The Holdout start's site and waves under the review kit, plus a sheet for every region the site touches, so the whole map can be read at once.
{
  starts: [site.start + kit.look + kit.notSiteDefault + {
    id: 'holdoutmaplook',
    kit+: [
      // Row ids take no minus sign, so a sheet's indices are spelled with m and p.
      { id: 'map_x%s_z%s' % [signed(x), signed(z)], item: 'regional_map', destination: pocket, paperMap: { x: x, z: z } }
      for x in sheets(bounds.x0, bounds.x1)
      for z in sheets(bounds.z0, bounds.z1)
      if !std.member(carried, { x: x, z: z })
    ],
  }],
}
