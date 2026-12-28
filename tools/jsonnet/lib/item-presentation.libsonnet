// `metadata` is the calling mod's generated item material file, so a mod classifies only its own models.
// A model's `pieces` are the distinct primitive `piece` names its GLB draws, which a worn model may cover.
// `overrides` name wear classes per model file and `supplies` a model's supply; both belong to that mod.
local prefixes = import '../../content/lib/item-material-prefixes.json';
local classify(material) =
  local matches = [prefixes[p] for p in std.objectFields(prefixes) if material != null && std.startsWith(material, p)];
  assert std.length(matches) == 1 : 'Material needs an explicit wear class: ' + std.toString(material);
  matches[0];
// The wear recipe a vehicle part's surface takes, by what the material is made of, whatever paint covers it later:
// the first match wins, so a coated steel is named before steel.
local recipes = [
  ['paint-', 'painted'],
  ['steel-stainless', 'protected'],
  ['steel-parkerized', 'protected'],
  ['steel-spall-black', 'protected'],
  ['steel', 'bare'],
  ['iron', 'bare'],
  ['alu', 'protected'],
  ['brass', 'protected'],
  ['copper', 'protected'],
  ['rubber', 'rubber'],
  ['glass', 'glass'],
  ['plastic', 'plastic'],
  ['polymer', 'plastic'],
  ['vinyl', 'plastic'],
  ['cloth', 'cloth'],
  ['cord', 'cloth'],
  ['webbing', 'cloth'],
  ['felt', 'cloth'],
  ['wood', 'wood'],
  ['reflective', 'graphic'],
];
local recipeOf(material) =
  local matches = [r[1] for r in recipes if material != null && std.startsWith(material, r[0])];
  if std.length(matches) > 0 then matches[0] else 'gentle';
function(metadata, overrides={}, supplies={}) {
  local decorate(model, parts) =
    local asset = metadata[model.file];
    local filename = std.strReplace(std.strReplace(model.file, 'assets/models/', ''), '.glb', '');
    local materials = if std.objectHas(overrides, filename) then overrides[filename] else [classify(m) for m in asset.materials];
    assert std.length(materials) == std.length(asset.materials) : 'Wear classes must cover every material: ' + model.id;
    model + (if std.objectHas(asset, 'bounds') then { drawnBounds: asset.bounds } else {}) + (if std.objectHas(asset, 'pieces') then { pieces: asset.pieces } else {}) + { itemPresentation: {
      materials: materials,
      wear: 'core',
      [if std.setMember(model.id, parts) then 'recipes']: [recipeOf(m) for m in asset.materials],
      supply: if std.objectHas(supplies, model.id) then supplies[model.id] else { kind: 'none' },
    } },
  // The models this pack's vehicle parts draw show their surfaces' wear.
  pack(pack):
    local parts = std.set([item.model for item in std.get(pack, 'items', []) if std.objectHas(item, 'vehicle')]);
    pack { models: [decorate(model, parts) for model in pack.models] },
}
