// Two roads climbing side by side, each a block below its grass verges: laid asphalt on the left, whose verges spill
// their slopes onto it, and tidy asphalt on the right, whose verge edges stay square. Each layer is one block, rows run
// along z and characters along x; the roads climb a block every `step` rows toward -z, so the paving's own rises ease
// along each road.
local step = 10;
local climbs = 4;
local depth = step * climbs;
local top(z) = std.floor((depth - 1 - z) / step);
local row(layer, z) =
  local verge = if layer <= top(z) + 1 then 'g' else '.';
  local paving(block) = if layer <= top(z) then block else '.';
  local run(char, count) = std.join('', [char for _ in std.range(1, count)]);
  run(verge, 4) + run(paving('l'), 8) + run(verge, 6) + run(paving('t'), 8) + run(verge, 4);
{
  templates: [{
    id: 'verge_spill_look_roads',
    lootContext: { usage: [], tier: 'Tier1' },
    size: [30, climbs + 1, depth],
    palette: { '.': 'air', g: 'grass', l: 'laid_asphalt', t: 'tidy_laid_asphalt' },
    layers: [[row(layer, z) for z in std.range(0, depth - 1)] for layer in std.range(0, climbs)],
  }],
}
