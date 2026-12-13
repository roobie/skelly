local campus = import '../skelly.deadvox.scenario.holdout/holdout-research-campus.libsonnet';
local strip = import '../skelly.deadvox.scenario.test-house/look-strip.libsonnet';
local pen = std.filter(function(template) template.id == 'campus_holding_pen', campus.templates)[0];
// The pen's amalgam marker, found in its layers so the look follows the plan.
local marker = std.filter(
  function(key) std.isObject(pen.palette[key]) && std.get(pen.palette[key], 'spawn') == 'amalgam',
  std.objectFields(pen.palette),
)[0];
local markerCell = [
  [x, y, z]
  for y in std.range(0, std.length(pen.layers) - 1)
  for z in std.range(0, std.length(pen.layers[y]) - 1)
  for x in std.range(0, std.length(pen.layers[y][z]) - 1)
  if pen.layers[y][z][x] == marker
][0];
local origin = [0, strip.floorTop - strip.blockSize, 0];
local at(cell) = [origin[i] + (cell[i] + (if i == 1 then 0 else 0.5)) * strip.blockSize for i in [0, 1, 2]];
// The pen alone on flat open ground: the test house's hills, water, tracks and woodland would break its yard.
{
  layouts: [strip.site('holdoutHoldingPenLook', {
    terrain: [],
    water: [],
    woodlands: [],
    tracks: [],
    vehicles: [],
    bays: [],
    buildings: [{ template: pen.id, position: origin, rotation: 0 }],
    // The marker's chance would leave the cage empty on some seeds, so the look raises its amalgam outright.
    authoredMarkers: false,
    actors: [{ type: 'amalgam', position: at(markerCell), chance: 1 }],
    // On the apron at the pen's entrance, outside the rail, facing the cage.
    player: { position: at(pen.access.entrance), bearing: 0 },
  })],
}
