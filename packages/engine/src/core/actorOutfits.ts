import { pickByWeight } from './actorMotion.ts';
import type { Actor } from './actorState.ts';
import type { Registry } from './content.ts';
import { spawnHolder } from './holders.ts';
import type { Inventory } from './inventory.ts';
import { ItemFactory } from './items.ts';
import { corpseLootPoint, lootTypeIssue, rollLoot } from './loot.ts';
import { fixedItemIssue } from './placementLoot.ts';
import { Rng } from './random.ts';
import type { ContentSection, FixedLootItemDef } from './schema.ts';
import { validateWornState, wornOccupancyIssue } from './wornState.ts';

type Report = (section: ContentSection, id: string, path: string, message: string) => void;
const corpseContext = corpseLootPoint('', 0, [0, 0, 0]).context;

export const checkActorOutfits = (registry: Registry, report: Report): void => {
  const fixedIssue = (recipe: FixedLootItemDef): string | undefined => {
    const issue =
      fixedItemIssue(registry, recipe, corpseContext) ??
      lootTypeIssue(registry, recipe.item, corpseContext, recipe.fitted);
    if (issue) {
      return issue;
    }
    for (const type of [recipe.cartridge, ...(recipe.cartridgeOdds ?? []).map(({ item }) => item)]) {
      if (type !== undefined) {
        const refused = lootTypeIssue(registry, type, corpseContext);
        if (refused) {
          return refused;
        }
      }
    }
    return undefined;
  };
  for (const outfit of registry.actorOutfits.values()) {
    checkOutfitRecipes(report, outfit, fixedIssue, registry);
  }
  for (const mix of registry.outfitMixes.values()) {
    for (const [index, entry] of mix.entries.entries()) {
      if (!registry.actorOutfits.has(entry.outfit)) {
        report('outfitMixes', mix.id, `.entries[${index}].outfit`, `no actor outfit "${entry.outfit}"`);
      }
    }
  }
  checkOutfitSources(registry, report);
};

/** The recipes of an outfit this kind of actor can put on: those for a slot its body wears. */
export const wearableRecipes = (
  outfit: { readonly worn?: Readonly<Record<string, FixedLootItemDef>> | undefined },
  wearSlots: readonly string[],
): [string, FixedLootItemDef][] => Object.entries(outfit.worn ?? {}).filter(([slot]) => wearSlots.includes(slot));

export const drawActorOutfit = (
  inventory: Inventory,
  type: Actor['type'],
  mixId: string,
  { seed, id }: { seed: number; id: number },
): Pick<Actor, 'outfit' | 'worn' | 'carry'> => {
  const { registry } = inventory;
  const mix = registry.outfitMixes.get(mixId);
  if (!mix) {
    throw new Error(`Missing outfit mix ${mixId}`);
  }
  const selected = pickByWeight(mix.entries, Rng.stream(seed, `actor-outfit:${id}`).next());
  const outfit = registry.actorOutfits.get(selected.outfit);
  if (!outfit) {
    throw new Error(`Missing actor outfit ${selected.outfit}`);
  }
  const rng = Rng.stream(seed, `actor-kit:${id}`);
  const point = { ...corpseLootPoint('', id, [0, 0, 0]), required: true };
  const rollGarment = (slot: string, recipe: FixedLootItemDef) => {
    const rolled = rollLoot(registry, { ...point, supply: { kind: 'fixed', items: [recipe] } }, rng);
    if (rolled.length !== 1) {
      throw new Error(`Outfit ${outfit.id} must materialize one worn item in ${slot}`);
    }
    return inventory.createRolled(rolled[0]!);
  };
  const bag = type.outfitBag;
  const copies = bag ? rng.int(bag.min, bag.max) : 1;
  const garments = bag ? Object.entries(outfit.worn ?? {}) : wearableRecipes(outfit, type.wearSlots);
  const worn: Actor['worn'] = {};
  const carry: Actor['carry'] = [];
  for (let copy = 0; copy < copies; copy++) {
    for (const [slot, recipe] of garments) {
      const item = rollGarment(slot, recipe);
      if (bag) {
        carry.push(item);
      } else {
        worn[slot] = item;
      }
    }
    for (const rolled of rollLoot(registry, { ...point, supply: outfit.carried ?? { kind: 'empty' } }, rng)) {
      carry.push(inventory.createRolled(rolled));
    }
  }
  validateWornState(registry, worn);
  return { outfit: outfit.id, worn, carry };
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Every source owner validates at this shared content boundary.
function checkOutfitSources(registry: Registry, report: Report) {
  const mixIssue = (mixId: string | undefined): string | undefined =>
    mixId === undefined || registry.outfitMixes.has(mixId) ? undefined : `no outfit mix "${mixId}"`;
  for (const section of ['templates', 'mapPieces'] as const) {
    for (const template of registry[section].values()) {
      for (const [char, entry] of Object.entries(template.palette)) {
        if (typeof entry === 'string') {
          continue;
        }
        const issue = mixIssue(entry.outfitMix);
        if (issue) {
          report(section, template.id, `.palette[${JSON.stringify(char)}].outfitMix`, issue);
        }
      }
    }
  }
  const checkPopulation = (
    population:
      | {
          defaultOutfitMix?: string | undefined;
          areas: readonly {
            bounds: { x0: number; x1: number; z0: number; z1: number };
            bottom: number;
            top: number;
            outfitMix: string;
          }[];
        }
      | undefined,
    section: ContentSection,
    id: string,
    path: string,
  ) => {
    if (!population) {
      return;
    }
    const defaultIssue = mixIssue(population.defaultOutfitMix);
    if (defaultIssue) {
      report(section, id, `${path}.defaultOutfitMix`, defaultIssue);
    }
    population.areas.forEach((area, index) => {
      const issue = mixIssue(area.outfitMix);
      if (issue) {
        report(section, id, `${path}.areas[${index}].outfitMix`, issue);
      }
      for (const prior of population.areas.slice(0, index)) {
        const horizontal =
          area.bounds.x0 < prior.bounds.x1 &&
          prior.bounds.x0 < area.bounds.x1 &&
          area.bounds.z0 < prior.bounds.z1 &&
          prior.bounds.z0 < area.bounds.z1;
        const vertical = area.bottom < prior.top && prior.bottom < area.top;
        if (horizontal && vertical) {
          report(section, id, `${path}.areas[${index}]`, 'overlaps another population area');
          break;
        }
      }
    });
  };
  for (const layout of registry.layouts.values()) {
    layout.actors?.forEach((spawn, index) => {
      const issue = mixIssue(spawn.outfitMix);
      if (issue) {
        report('layouts', layout.id, `.actors[${index}].outfitMix`, issue);
      }
    });
    layout.buildings.forEach((building, index) => {
      const issue = mixIssue(building.outfitMix);
      if (issue) {
        report('layouts', layout.id, `.buildings[${index}].outfitMix`, issue);
      }
    });
    checkPopulation(layout.population, 'layouts', layout.id, '.population');
  }
  for (const scenario of registry.scenarios.values()) {
    if (scenario.kind !== 'assembledCity') {
      continue;
    }
    scenario.city.lots?.forEach((lot, index) => {
      const issue = mixIssue(lot.outfitMix);
      if (issue) {
        report('scenarios', scenario.id, `.city.lots[${index}].outfitMix`, issue);
      }
    });
    checkPopulation(scenario.population.outfit, 'scenarios', scenario.id, '.population.outfit');
  }
}

function checkWornRecipe(
  registry: Registry,
  slot: string,
  recipe: FixedLootItemDef,
  fixedIssue: (recipe: FixedLootItemDef) => string | undefined,
): string | undefined {
  const issue =
    fixedIssue(recipe) ??
    (spawnHolder(registry, recipe.item, recipe.loose) === undefined
      ? undefined
      : 'worn recipes cannot wear packaging; use a loose item');
  if (issue) {
    return issue;
  }
  try {
    const item = new ItemFactory().create(registry, recipe.item);
    for (const [name, type] of Object.entries(recipe.fitted ?? {})) {
      item.slots ??= {};
      item.slots[name] = new ItemFactory().create(registry, type);
    }
    return wornOccupancyIssue(registry, slot, item);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function checkOutfitRecipes(
  report: Report,
  outfit: NonNullable<ReturnType<Registry['actorOutfits']['get']>>,
  fixedIssue: (recipe: FixedLootItemDef) => string | undefined,
  registry: Registry,
) {
  const refuse = (path: string, message: string) => report('actorOutfits', outfit.id, path, message);
  for (const [slot, recipe] of Object.entries(outfit.worn ?? {})) {
    const issue = checkWornRecipe(registry, slot, recipe, fixedIssue);
    if (issue) {
      refuse(`.worn.${slot}`, issue);
    }
  }
  const supply = outfit.carried;
  if (supply?.kind === 'fixed') {
    supply.items.forEach((recipe, index) => {
      const issue = fixedIssue(recipe);
      if (issue) {
        refuse(`.carried.items[${index}]`, issue);
      }
    });
  }
  const checkType = (type: string | undefined): void => {
    if (type !== undefined) {
      const issue = lootTypeIssue(registry, type, corpseContext);
      if (issue) {
        refuse('.carried.table', issue);
      }
    }
  };
  const seen = new Set<string>();
  const tableIssue = (id: string): void => {
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    const table = registry.loot.get(id);
    if (!table) {
      refuse('.carried.table', `no loot table "${id}"`);
      return;
    }
    for (const entry of table.entries) {
      if (entry.table) {
        tableIssue(entry.table);
      }
      checkType(entry.item);
    }
    for (const { item } of table.cartridgeOdds ?? []) {
      checkType(item);
    }
  };
  if (supply && 'table' in supply && supply.table !== undefined) {
    tableIssue(supply.table);
  }
}
