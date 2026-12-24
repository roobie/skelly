// A vehicle look names what a wrecker pulls; what rests on that goes with it, read from the blueprint's own supports,
// so a changed blueprint cannot leave a part in the air.
local blueprints =
  (import 'vehicles.jsonnet').vehicleBlueprints
  + (import 'military-truck.jsonnet').vehicleBlueprints
  + (import 'troop-carrier.jsonnet').vehicleBlueprints
  + (import 'fire-engine.jsonnet').vehicleBlueprints;
function(blueprint, pulled)
  local found = [candidate for candidate in blueprints if candidate.id == blueprint];
  assert found != [] : 'import the file that authors the blueprint ' + blueprint;
  local fittings = found[0].fittings;
  local gone(removed) =
    local fallen = [
      fitting.id
      for fitting in fittings
      if !std.member(removed, fitting.id) && std.length([id for id in fitting.supportedBy if std.member(removed, id)]) > 0
    ];
    if fallen == [] then removed else gone(removed + fallen);
  gone(pulled)
