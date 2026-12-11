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

/** Whether every outfit the mix can draw fits the actor type: only humanoids wear. */
export const outfitMixFits = (registry: Registry, type: Pick<Actor['type'], 'model'>, mixId: string): boolean =>
  type.model === 'humanoid' ||
  !registry.outfitMixes
    .get(mixId)
    ?.entries.some(({ outfit }) => Object.keys(registry.actorOutfits.get(outfit)?.worn ?? {}).length > 0);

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
  if (type.model !== 'humanoid' && Object.keys(outfit.worn ?? {}).length > 0) {
    throw new Error('Only humanoid actors may own worn items');
  }
  const rng = Rng.stream(seed, `actor-kit:${id}`);
  const point = { ...corpseLootPoint('', id, [0, 0, 0]), required: true };
  const worn = Object.fromEntries(
    Object.entries(outfit.worn ?? {}).map(([slot, recipe]) => {
      const rolled = rollLoot(registry, { ...point, supply: { kind: 'fixed', items: [recipe] } }, rng);
      if (rolled.length !== 1) {
        throw new Error(`Outfit ${outfit.id} must materialize one worn item in ${slot}`);
      }
      return [slot, inventory.createRolled(rolled[0]!)];
    }),
  );
  validateWornState(registry, worn);
  const carry = rollLoot(registry, { ...point, supply: outfit.carried ?? { kind: 'empty' } }, rng).map((rolled) =>
    inventory.createRolled(rolled),
  );
  return { outfit: outfit.id, worn, carry };
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Every source owner validates at this shared content boundary.
function checkOutfitSources(registry: Registry, report: Report) {
  const sourceIssue = (mixId: string | undefined, typeId: string): string | undefined => {
    if (mixId === undefined) {
      return undefined;
    }
    const mix = registry.outfitMixes.get(mixId);
    if (!mix) {
      return `no outfit mix "${mixId}"`;
    }
    const type = registry.actors.get(typeId);
    if (type && !outfitMixFits(registry, type, mixId)) {
      return 'Only humanoid actors may own worn items';
    }
    return undefined;
  };
  for (const section of ['templates', 'mapPieces'] as const) {
    for (const template of registry[section].values()) {
      for (const [char, entry] of Object.entries(template.palette)) {
        if (typeof entry === 'string') {
          continue;
        }
        const issue = sourceIssue(entry.outfitMix, entry.spawn!);
        if (issue) {
          report(section, template.id, `.palette[${JSON.stringify(char)}].outfitMix`, issue);
        }
      }
    }
  }
  const mixIssue = (mixId: string | undefined): string | undefined =>
    mixId === undefined || registry.outfitMixes.has(mixId) ? undefined : `no outfit mix "${mixId}"`;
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
      const issue = sourceIssue(spawn.outfitMix, spawn.type);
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

function checkOutfitRecipes(
  report: Report,
  outfit: NonNullable<ReturnType<Registry['actorOutfits']['get']>>,
  fixedIssue: (recipe: FixedLootItemDef) => string | undefined,
  registry: Registry,
) {
  const refuse = (path: string, message: string) => report('actorOutfits', outfit.id, path, message);
  for (const [slot, recipe] of Object.entries(outfit.worn ?? {})) {
    const issue =
      fixedIssue(recipe) ??
      (spawnHolder(registry, recipe.item, recipe.loose) === undefined
        ? undefined
        : 'worn recipes cannot wear packaging; use a loose item');
    if (issue) {
      refuse(`.worn.${slot}`, issue);
      continue;
    }
    const item = new ItemFactory().create(registry, recipe.item);
    for (const [name, type] of Object.entries(recipe.fitted ?? {})) {
      item.slots ??= {};
      item.slots[name] = new ItemFactory().create(registry, type);
    }
    const occupancy = wornOccupancyIssue(registry, slot, item);
    if (occupancy) {
      refuse(`.worn.${slot}`, occupancy);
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
