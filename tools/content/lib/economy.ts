import catalogue from '../../../packages/skelly-assets/models/guns/tables/catalogue.json' with { type: 'json' };
import groups from './economy-groups.json' with { type: 'json' };
import { itemPack as applyPolicy } from './item-policy.ts';
import { ids } from './severed-parts.ts';

export const itemPack = applyPolicy;

// A severed part comes only from a cut.
const placedOnly = new Set([...groups.placedOnly, ...ids]);
// A gun without a playable action and loose parts players cannot assemble have no place in loot.
const notSpawnable = new Set([
  ...groups.notSpawnable,
  ...catalogue.parts.filter((entry) => 'params' in entry).map((entry) => entry.id),
]);

interface Item {
  id: string;
  opticView?: string;
  vehicle?: unknown;
}

function authorEconomy(item: Item) {
  const { id } = item;
  const notLoot = item.opticView === 'unavailable' || placedOnly.has(id);
  // Vehicle parts arrive fitted to vehicles, not loose.
  if (notLoot || 'vehicle' in item || notSpawnable.has(id)) {
    return { id, notLoot, usage: [], tiers: [] };
  }
  const { tiers } = groups;
  if (groups.militaryItems.includes(id)) {
    return { id, notLoot, usage: ['Military'], tiers: id === 'night_vision_goggles' ? ['Tier3'] : ['Tier2', 'Tier3'] };
  }
  if (groups.medicalItems.includes(id)) {
    return { id, notLoot, usage: ['Medical'], tiers };
  }
  if (groups.policeItems.includes(id)) {
    return { id, notLoot, usage: ['Police'], tiers };
  }
  if (groups.huntingItems.includes(id)) {
    return { id, notLoot, usage: ['Hunting'], tiers: id === 'optic_hunting_3_9x' ? ['Tier2'] : tiers };
  }
  if (groups.commonItems.includes(id)) {
    return { id, notLoot, usage: groups.usages, tiers };
  }
  throw new Error(`author economy metadata for ${id}`);
}

export const itemEconomy = (items: readonly Item[]) => items.map(authorEconomy);

const residential = { usage: ['Residential'], tier: 'Tier1' };
function context(template: string) {
  if (groups.military.includes(template)) {
    return { usage: ['Military'], tier: 'Tier2' };
  }
  if (groups.medical.includes(template)) {
    return { usage: ['Medical'], tier: 'Tier1' };
  }
  if (groups.industrial.includes(template)) {
    return { usage: ['Industrial'], tier: 'Tier1' };
  }
  if (groups.residential.includes(template)) {
    return residential;
  }
  throw new Error(`author a loot context for ${template}`);
}

interface Template {
  id: string;
  palette: Record<string, string | object>;
}

function anchor(template: string, char: string, entry: string | object) {
  if (typeof entry === 'string') {
    return entry;
  }
  if (template === 'camp_hq' && char === 'R') {
    return { ...entry, lootUsage: ['Residential'] };
  }
  const hunter = template === 'hunter_cabin' || template === 'playtest_hunter_cabin';
  const dad = template === 'dads_cabin' || template === 'playtest_dads_cabin';
  if ((hunter && char === 'C') || (dad && char === 'G')) {
    return {
      ...entry,
      lootUsage: ['Hunting'],
      loot: 'hunting_cache',
      ...(hunter ? { furniture: 'hunting_crate' } : {}),
    };
  }
  return entry;
}

function authorTemplate(template: Template) {
  return {
    ...template,
    lootContext: context(template.id),
    palette: Object.fromEntries(
      Object.entries(template.palette).map(([char, entry]) => [char, anchor(template.id, char, entry)]),
    ),
  };
}

interface Content {
  items?: readonly object[];
  templates?: readonly Template[];
  layouts?: readonly { buildings: readonly { template: string }[] }[];
}

export const pack = <T extends object>(content: T & Content) => ({
  ...applyPolicy(content),
  ...(content.templates && { templates: content.templates.map(authorTemplate) }),
  ...(content.layouts && {
    layouts: content.layouts.map((layout) => ({
      ...layout,
      lootContext: residential,
      buildings: layout.buildings.map((building) => ({ ...building, lootContext: context(building.template) })),
    })),
  }),
});
