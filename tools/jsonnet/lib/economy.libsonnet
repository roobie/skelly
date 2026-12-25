// A scarcity edit must reach both languages, including items outside the pair test's fixtures.
local groups = import '../../content/lib/economy-groups.json';
local usages = groups.usages;
local tiers = groups.tiers;
local militaryItems = groups.militaryItems;
local medicalItems = groups.medicalItems;
local policeItems = groups.policeItems;
local huntingItems = groups.huntingItems;
local commonItems = groups.commonItems;
// A severed part comes only from a cut, so none is loot.
local placedOnly = groups.placedOnly + (import 'tools/jsonnet/lib/severed-parts.libsonnet').ids;
// A gun the hands cannot yet work spawns nowhere; where it spawns, and how rarely, waits on its action.
// A loose gun part has no use until players can assemble guns, so none spawns as loot (`things/WORK.md`, "Decisions").
local notSpawnable = groups.notSpawnable
  + [entry.id for entry in (import 'packages/skelly-assets/models/guns/tables/catalogue.jsonnet').parts if std.objectHas(entry, 'params')];
local residential = groups.residential;
local industrial = groups.industrial;
local medical = groups.medical;
local military = groups.military;
local context(template) =
  assert std.member(residential + industrial + medical + military, template) : 'author a loot context for ' + template;
  if std.member(military, template) then { usage: ['Military'], tier: 'Tier2' }
  else if std.member(medical, template) then { usage: ['Medical'], tier: 'Tier1' }
  else if std.member(industrial, template) then { usage: ['Industrial'], tier: 'Tier1' }
  else { usage: ['Residential'], tier: 'Tier1' };
local anchorUsage(template, char, entry) =
  if std.member(['dads_cabin', 'playtest_dads_cabin'], template) && char == 'G' then ['Hunting']
  else if std.member(['hunter_cabin', 'playtest_hunter_cabin'], template) && char == 'C' then ['Hunting']
  else if template == 'camp_hq' && char == 'R' then ['Residential']
  else null;
local authorTemplate(template) = template + {
  lootContext: context(template.id),
  palette: {
    [char]:
      local entry = template.palette[char];
      local override = if std.type(entry) == 'object' then anchorUsage(template.id, char, entry) else null;
      if override == null then entry else entry + { lootUsage: override }
        + (if override == ['Hunting'] then { loot: 'hunting_cache' }
           + (if std.member(['hunter_cabin', 'playtest_hunter_cabin'], template.id) then { furniture: 'hunting_crate' } else {})
           else {})
    for char in std.objectFields(template.palette)
  },
};
// Vehicle parts arrive fitted to vehicles, so none spawns as loose loot. A placed-only item (`notLoot`) is never rolled.
local viewUnavailable(item) = std.get(item, 'opticView', null) == 'unavailable';
local spawnsLoose(item) = !(std.objectHas(item, 'vehicle') || viewUnavailable(item) || std.member(placedOnly + notSpawnable, item.id));
local authorEconomy(item) =
  assert !spawnsLoose(item) || std.member(commonItems + militaryItems + medicalItems + policeItems + huntingItems, item.id) : 'author economy metadata for ' + item.id;
  { id: item.id, notLoot: viewUnavailable(item) || std.member(placedOnly, item.id) } +
    if !spawnsLoose(item) then { usage: [], tiers: [] }
    else if std.member(militaryItems, item.id) then { usage: ['Military'], tiers: if item.id == 'night_vision_goggles' then ['Tier3'] else ['Tier2', 'Tier3'] }
    else if std.member(medicalItems, item.id) then { usage: ['Medical'], tiers: tiers }
    else if std.member(policeItems, item.id) then { usage: ['Police'], tiers: tiers }
    else if std.member(huntingItems, item.id) then { usage: ['Hunting'], tiers: if item.id == 'optic_hunting_3_9x' then ['Tier2'] else tiers }
    else { usage: usages, tiers: tiers };
{
  itemEconomy(items):: [authorEconomy(item) for item in items],
  itemPack(content):: (import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack(content),
  pack(content):: self.itemPack(content)
    + (if std.objectHas(content, 'templates') then { templates: [authorTemplate(template) for template in content.templates] } else {})
    + (if std.objectHas(content, 'layouts') then {
      layouts: [layout + {
        lootContext: { usage: ['Residential'], tier: 'Tier1' },
        buildings: [building + { lootContext: context(building.template) } for building in layout.buildings],
      } for layout in content.layouts],
    } else {}),
}
