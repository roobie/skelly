local references(value) =
  if std.isArray(value) then std.flattenArrays([references(entry) for entry in value])
  else if std.isObject(value) then std.flattenArrays([
    if key == 'model' && std.isString(value[key]) then [value[key]]
    else if key == 'overTorso' then std.objectValues(value[key])
    else if key == 'models' then [id for id in value[key] if std.isString(id)]
    else references(value[key])
    for key in std.objectFields(value)
  ])
  else [];
// Map layout places content by id and names no model, and a consumer's map pieces can cost more to
// evaluate than all the rest of it, so the walk leaves those collections unevaluated. Layout schemas
// are strict and carry no model field, so extending them must also extend admission.
local layout = { mapStyles: true, mapPieces: true, mapAssemblies: true, mapSites: true, mapPools: true };
local named(pack) = { [key]: pack[key] for key in std.objectFields(pack) if !std.objectHas(layout, key) };
// The `index` rows that the packs in `consumers` name.
function(index, consumers)
  // Membership by object key: one lookup, where a set test compares ids at every step of its search.
  local used = { [id]: true for id in std.set(references([named(pack) for pack in consumers])) };
  [model for model in index if std.objectHas(used, model.id)]
