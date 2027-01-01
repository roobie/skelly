// Pure craft planning: no removal, effect, timer or world mutation.
import type { BlockEntity } from './blockEntities.ts';
import type { CellDisassemblyPlan } from './cellWork.ts';
import { type CraftCharacter, skillEffectLevel } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { consumableCovers, consumableRefusal, drainOver } from './consumableSlot.ts';
import type { RecipeDef, Registry } from './content.ts';
import { coreRefusal, type Refusal } from './coreText.ts';
import { allocateLiquids, type CraftLiquid, type LiquidDemand } from './craftLiquids.ts';
import type { DisassemblyPlan, PieceDisassemblyPlan } from './disassembly.ts';
import { heatInReach } from './heat.ts';
import type { Location } from './inventory.ts';
import { craftComponentEligible, type Item, isEmpty } from './items.ts';
import { countText } from './numberText.ts';
import type { PartServicePlan } from './partService.ts';
import type { ReachEntry, ReachSnapshot } from './reach.ts';
import { recipeSkillRequirements } from './recipeSkills.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';
import { gameSeconds } from './time.ts';
import { exactComponentCount, exactLiquidVolume, type WorldDestination } from './worldDestination.ts';

interface CraftComponent {
  item: Item;
  count: number;
  from: Location;
}
interface CraftPlan {
  kind: 'craft';
  recipe: string;
  destination?: WorldDestination;
  components: CraftComponent[];
  selectedAlternatives: CraftPreference;
  liquids: CraftLiquid[];
  tools: { item: Item; quality: string }[];
  workstation?: BlockEntity;
  /** Game seconds, not simulation seconds. */
  gather: number;
  work: number;
}
export type WorkPlan = CraftPlan | DisassemblyPlan | PieceDisassemblyPlan | CellDisassemblyPlan | PartServicePlan;
interface CraftMissing {
  reason: string;
  knowledge: boolean;
  skills: { skill: string; required: number; available: number }[];
  qualities: { quality: string; required: number; available: number }[];
  workstation?: string;
  /** Why the station in reach can't serve, where there is one. */
  stationRefusal?: Refusal;
  /** Why no fire in reach gives the heat the recipe needs. */
  heatRefusal?: Refusal;
  /** Raw stock per alternative; groups and tools may compete for it. */
  components: { group: number; alternatives: (AlternativeRef & { needed: bigint; available: bigint })[] }[];
}
export type CraftRequirements = Omit<CraftMissing, 'reason'>;
export type CraftResult = { plan: CraftPlan } | { missing: CraftMissing; refusal: Refusal };
export type AlternativeRef = { kind: 'item'; item: string } | { kind: 'liquid'; liquid: string };
export type CraftPreference = Readonly<Record<number, AlternativeRef>>;
export type CraftSources = Readonly<Record<number, readonly number[]>>;
const alternativeRef = (input: RecipeDef['components'][number][number]): AlternativeRef =>
  'item' in input ? { kind: 'item', item: input.item } : { kind: 'liquid', liquid: input.liquid };
const sameAlternative = (a: AlternativeRef, b: AlternativeRef): boolean =>
  a.kind === b.kind &&
  ('item' in a && 'item' in b ? a.item === b.item : 'liquid' in a && 'liquid' in b && a.liquid === b.liquid);

interface ReachIndex {
  byType: Map<string, ReachEntry[]>;
  byLiquid: Map<string, ReachEntry[]>;
  qualities: Map<string, { entry: ReachEntry; level: number }[]>;
}
const indexes = new WeakMap<ReachSnapshot, Map<boolean, ReachIndex>>();
const plans = new WeakMap<ReachSnapshot, WeakMap<RecipeDef, Map<string, CraftPlan | null>>>();
const cachedPlans = (snapshot: ReachSnapshot, recipe: RecipeDef): Map<string, CraftPlan | null> => {
  let recipes = plans.get(snapshot);
  if (!recipes) {
    recipes = new WeakMap();
    plans.set(snapshot, recipes);
  }
  let cache = recipes.get(recipe);
  if (!cache) {
    cache = new Map();
    recipes.set(recipe, cache);
  }
  return cache;
};
// Copy plan records, not owned Items. A caller cannot mutate a later cached allocation.
const copyPlan = (plan: CraftPlan): CraftPlan => ({
  ...plan,
  selectedAlternatives: Object.fromEntries(
    Object.entries(plan.selectedAlternatives).map(([group, choice]) => [group, { ...choice }]),
  ),
  components: plan.components.map((component) => ({ ...component, from: { ...component.from } })),
  tools: plan.tools.map((tool) => ({ ...tool })),
  liquids: plan.liquids.map((draw) => ({
    ...draw,
    sources: draw.sources.map((source) => ({ ...source, from: { ...source.from } })),
  })),
});
const liquidVolume = (item: Item): number =>
  item.liquidContents?.kind === 'filled' ? item.liquidContents.volumeMicrolitres : 0;
const indexLiquidReach = (snapshot: ReachSnapshot): Map<string, ReachEntry[]> => {
  const byLiquid = new Map<string, ReachEntry[]>();
  for (const entry of snapshot.entries) {
    const { item } = entry;
    const contents = item.liquidContents;
    if (
      contents?.kind !== 'filled' ||
      !snapshot.player.inventory.planLiquidDraws([
        { uid: item.uid, liquid: contents.liquid, volumeMicrolitres: contents.volumeMicrolitres },
      ]).ok
    ) {
      continue;
    }
    const vessels = byLiquid.get(contents.liquid) ?? [];
    vessels.push(entry);
    byLiquid.set(contents.liquid, vessels);
  }
  for (const entries of byLiquid.values()) {
    entries.sort(
      (a, b) =>
        a.handlingTime - b.handlingTime || liquidVolume(a.item) - liquidVolume(b.item) || a.item.uid - b.item.uid,
    );
  }
  return byLiquid;
};

/** Derived per-snapshot index, not an owning UID lookup or a global item registry. */
export const indexCraftReach = (snapshot: ReachSnapshot, consumeFitted = false): ReachIndex => {
  const cached = indexes.get(snapshot)?.get(consumeFitted);
  if (cached) {
    return cached;
  }
  const byType = new Map<string, ReachEntry[]>();
  const qualities = new Map<string, { entry: ReachEntry; level: number }[]>();
  let byLiquid: Map<string, ReachEntry[]> | undefined;
  for (const entry of snapshot.entries) {
    const { item } = entry;
    if (craftComponentEligible(item, consumeFitted)) {
      const candidates = byType.get(item.type) ?? [];
      candidates.push(entry);
      byType.set(item.type, candidates);
    }
    if (item.condition <= 0) {
      continue;
    }
    for (const [quality, level] of Object.entries(
      snapshot.player.inventory.registry.items.get(item.type)?.tool?.qualities ?? {},
    )) {
      const providers = qualities.get(quality) ?? [];
      providers.push({ entry, level });
      qualities.set(quality, providers);
    }
  }
  for (const entries of byType.values()) {
    entries.sort((a, b) => a.handlingTime - b.handlingTime || stackTie(a.item, b.item));
  }
  const index = {
    byType,
    qualities,
    get byLiquid() {
      byLiquid ??= indexLiquidReach(snapshot);
      return byLiquid;
    },
  };
  const variants = indexes.get(snapshot) ?? new Map<boolean, ReachIndex>();
  variants.set(consumeFitted, index);
  indexes.set(snapshot, variants);
  return index;
};

const stackTie = (a: Item, b: Item): number => a.count - b.count || a.condition - b.condition || a.uid - b.uid;
interface Allocation {
  components: CraftComponent[];
  gather: number;
}
const compareAllocation = (a: Allocation, b: Allocation): number => {
  if (a.gather !== b.gather) {
    return a.gather - b.gather;
  }
  const left = [...a.components].sort((x, y) => stackTie(x.item, y.item));
  const right = [...b.components].sort((x, y) => stackTie(x.item, y.item));
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const difference = stackTie(left[i]!.item, right[i]!.item);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
};

/** Handling is authored in simulation seconds; plans and work durations are game seconds. */
export const gatherGameSeconds = (handlingTime: number, clockRatio: number): number => handlingTime * clockRatio;

/** Spec ordering within a type; retrieving a stack costs once, even for a partial count. */
const allocate = (
  entries: readonly ReachEntry[],
  needed: bigint,
  reserved: ReadonlySet<number>,
  clockRatio: number,
): Allocation | undefined => {
  const allocation: Allocation = { components: [], gather: 0 };
  let remaining = needed;
  // The snapshot index is already in cost/tie order. Reserving tools cannot change it.
  for (const entry of entries) {
    const { item } = entry;
    if (reserved.has(item.uid)) {
      continue;
    }
    const { location, handlingTime } = entry;
    const available = BigInt(item.count);
    const taken = available < remaining ? available : remaining;
    allocation.components.push({ item, count: Number(taken), from: location });
    allocation.gather += gatherGameSeconds(handlingTime, clockRatio);
    remaining -= taken;
    if (remaining === 0n) {
      return allocation;
    }
  }
  return undefined;
};

/** What the character's skills and the tools and workstations in reach give against required skills and qualities. */
export const toolSkillStatus = (
  needs: Pick<RecipeDef, 'skills' | 'qualities'>,
  snapshot: ReachSnapshot,
  character: CraftCharacter,
  consumeFitted?: boolean,
): Pick<CraftRequirements, 'skills' | 'qualities'> => {
  const index = indexCraftReach(snapshot, consumeFitted);
  return {
    skills: recipeSkillRequirements(snapshot.player.inventory.registry, needs).map(({ skill, level }) => ({
      skill,
      required: level,
      available: skillEffectLevel(character.skills[skill] ?? SKILL_LEVEL_MIN),
    })),
    qualities: Object.entries(needs.qualities).map(([quality, required]) => ({
      quality,
      required,
      available: Math.max(
        0,
        ...(index.qualities.get(quality) ?? []).map((provider) => provider.level),
        ...snapshot.workstations.map((station) => station.qualities[quality] ?? 0),
      ),
    })),
  };
};

/** The first skill or tool quality short of its requirement, as the line a refusal shows. */
export const equipmentRefusal = (
  registry: Registry,
  status: Pick<CraftRequirements, 'skills' | 'qualities'>,
): Refusal | undefined => {
  if (status.skills.some(({ available, required }) => available < required)) {
    return coreRefusal(registry, 'skillTooLow');
  }
  const quality = status.qualities.find(({ available, required }) => available < required);
  return quality ? coreRefusal(registry, 'toolNotInReach', { quality: quality.quality }) : undefined;
};

const equipmentStatus = (recipe: RecipeDef, snapshot: ReachSnapshot, character: CraftCharacter): CraftRequirements => ({
  knowledge: !character.knownRecipes.has(recipe.id),
  ...toolSkillStatus(recipe, snapshot, character, recipe.consumeFitted),
  ...stationStatus(recipe, snapshot),
  ...heatStatus(recipe, snapshot),
  components: [],
});

/** A missing heat, telling a fire that isn't lit from none hot enough in reach. */
const heatStatus = (recipe: RecipeDef, snapshot: ReachSnapshot): Pick<CraftRequirements, 'heatRefusal'> => {
  if (!recipe.heat) {
    return {};
  }
  const { inventory } = snapshot.player;
  const { until, unlit, weak } = heatInReach(inventory, recipe.heat.level);
  // Outside a game there is no time for a fire to run out in.
  if (until !== undefined && until > (inventory.foodClock() ?? Number.NEGATIVE_INFINITY)) {
    return {};
  }
  const piece = (entity: BlockEntity) => ({ piece: inventory.entities.defOf(entity).name.toLowerCase() });
  if (unlit) {
    return { heatRefusal: coreRefusal(inventory.registry, 'heatNotLit', piece(unlit)) };
  }
  return {
    heatRefusal: weak
      ? coreRefusal(inventory.registry, 'heatTooWeak', piece(weak))
      : coreRefusal(inventory.registry, 'heatNotInReach'),
  };
};

/** The stations in reach a recipe can use now, of its kind and powered where the kind needs it, the best first. */
export const usableStations = (recipe: RecipeDef, snapshot: ReachSnapshot) =>
  snapshot.workstations
    .filter((station) => stationMatches(recipe, station) && !snapshot.player.inventory.machineRefusal(station.entity))
    .sort((a, b) => b.workFactorBonus - a.workFactorBonus || a.entity.uid - b.entity.uid);

/**
 * The piece that would serve a recipe's station: the planned one, one in reach, or any; and a machine's watts. The Work
 * screen asks here because it may not read a piece's definition itself.
 */
export const stationPiece = (
  registry: Pick<Registry, 'furniture' | 'powerDevices'>,
  station: string | null | undefined,
  planned: string | undefined,
  reach: ReachSnapshot,
): { readonly name: string; readonly watts?: number } | null => {
  if (!station) {
    return null;
  }
  const provides = (piece: { workstation?: { id: string } | undefined }) => piece.workstation?.id === station;
  const def =
    registry.furniture.get(planned ?? '') ??
    reach.workstations.map(({ entity }) => registry.furniture.get(entity.type)!).find(provides) ??
    [...registry.furniture.values()].find(provides)!;
  const device = def.power && registry.powerDevices.get(def.power.device);
  return { name: def.name, ...(device?.kind === 'consumer' ? { watts: device.demandWatts } : {}) };
};

/** A missing station, with the nearest unusable one's reason where one of its kind is in reach. */
const stationStatus = (
  recipe: RecipeDef,
  snapshot: ReachSnapshot,
): Pick<CraftRequirements, 'workstation' | 'stationRefusal'> => {
  if (!recipe.workstation || usableStations(recipe, snapshot).length > 0) {
    return {};
  }
  const nearest = snapshot.workstations.find((station) => stationMatches(recipe, station));
  const stationRefusal = nearest && snapshot.player.inventory.machineRefusal(nearest.entity);
  return { workstation: recipe.workstation, ...(stationRefusal ? { stationRefusal } : {}) };
};

/** Raw requirement status shared by planning and readouts, before filtering shortages. */
export const requirementStatus = (
  recipe: RecipeDef,
  snapshot: ReachSnapshot,
  character: CraftCharacter,
): CraftRequirements => {
  const index = indexCraftReach(snapshot, recipe.consumeFitted);
  return {
    ...equipmentStatus(recipe, snapshot, character),
    components: recipe.components.map((group, groupIndex) => ({
      group: groupIndex,
      alternatives: group.map((alternative, altIndex) =>
        'item' in alternative
          ? {
              kind: 'item' as const,
              item: alternative.item,
              needed: exactComponentCount(recipe, groupIndex, altIndex),
              available: (index.byType.get(alternative.item) ?? []).reduce(
                (sum, entry) => sum + BigInt(entry.item.count),
                0n,
              ),
            }
          : {
              kind: 'liquid' as const,
              liquid: alternative.liquid,
              needed: exactLiquidVolume(recipe, groupIndex, altIndex),
              available: (index.byLiquid.get(alternative.liquid) ?? []).reduce(
                (sum, entry) =>
                  sum +
                  BigInt(
                    entry.item.liquidContents!.kind === 'filled' ? entry.item.liquidContents!.volumeMicrolitres : 0,
                  ),
                0n,
              ),
            },
      ),
    })),
  };
};

interface CraftSelection {
  prefer?: CraftPreference | undefined;
  sources?: CraftSources | undefined;
}
interface Combination {
  requirements: Map<string, bigint>;
  demands: LiquidDemand[];
  selected: CraftPreference;
}
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const nextLiquidPerUnit = (
  liquidPerUnit: ReadonlyMap<string, bigint>,
  liquid: string,
  volumeBig: bigint,
  resultCount: bigint,
): bigint | undefined => {
  if (volumeBig > MAX_SAFE_BIGINT || volumeBig % resultCount !== 0n) {
    return undefined;
  }
  const perUnit = (liquidPerUnit.get(liquid) ?? 0n) + volumeBig / resultCount;
  return perUnit > MAX_SAFE_BIGINT ? undefined : perUnit;
};
const allowedLiquidEntries = (
  index: ReachIndex,
  sources: CraftSources,
  group: number,
  liquid: string,
): ReachEntry[] => {
  const candidates = index.byLiquid.get(liquid) ?? [];
  const restricted = sources[group];
  return restricted === undefined
    ? candidates
    : [...new Set(restricted)].flatMap((uid) => candidates.filter((entry) => entry.item.uid === uid));
};

type ComponentUndo =
  | { readonly kind: 'item'; readonly item: string; readonly previous: bigint | undefined; readonly group: number }
  | { readonly kind: 'liquid'; readonly liquid: string; readonly previous: bigint | undefined; readonly group: number };

interface ComponentSearchState {
  requirements: Map<string, bigint>;
  demands: LiquidDemand[];
  liquidPerUnit: Map<string, bigint>;
  selected: Record<number, AlternativeRef>;
}

interface ComponentSearchFrame {
  group: number;
  altIndex: number;
  undo?: ComponentUndo;
}

const undoComponentChoice = (undo: ComponentUndo, state: ComponentSearchState): void => {
  delete state.selected[undo.group];
  if (undo.kind === 'item') {
    if (undo.previous === undefined) {
      state.requirements.delete(undo.item);
    } else {
      state.requirements.set(undo.item, undo.previous);
    }
    return;
  }
  state.demands.pop();
  if (undo.previous === undefined) {
    state.liquidPerUnit.delete(undo.liquid);
  } else {
    state.liquidPerUnit.set(undo.liquid, undo.previous);
  }
};

const popComponentFrame = (stack: ComponentSearchFrame[], state: ComponentSearchState): void => {
  const finished = stack.pop();
  if (finished?.undo) {
    undoComponentChoice(finished.undo, state);
  }
};

const pushComponentAlternative = (
  context: {
    recipe: RecipeDef;
    index: ReachIndex;
    prefer: CraftPreference;
    sources: CraftSources;
    resultCount: bigint;
  },
  state: ComponentSearchState,
  stack: ComponentSearchFrame[],
  frame: ComponentSearchFrame,
): void => {
  const { recipe, index, prefer, sources, resultCount } = context;
  const { group, altIndex } = frame;
  frame.altIndex += 1;
  const alternative = recipe.components[group]![altIndex]!;
  const ref = alternativeRef(alternative);
  if (prefer[group] !== undefined && !sameAlternative(prefer[group]!, ref)) {
    return;
  }
  if ('item' in alternative) {
    const previous = state.requirements.get(alternative.item);
    state.requirements.set(alternative.item, (previous ?? 0n) + exactComponentCount(recipe, group, altIndex));
    state.selected[group] = ref;
    stack.push({
      group: group + 1,
      altIndex: 0,
      undo: { kind: 'item', item: alternative.item, previous, group },
    });
    return;
  }
  const volumeBig = exactLiquidVolume(recipe, group, altIndex);
  const nextPerUnit = nextLiquidPerUnit(state.liquidPerUnit, alternative.liquid, volumeBig, resultCount);
  if (nextPerUnit === undefined) {
    return;
  }
  const previous = state.liquidPerUnit.get(alternative.liquid);
  state.liquidPerUnit.set(alternative.liquid, nextPerUnit);
  const allowed = allowedLiquidEntries(index, sources, group, alternative.liquid);
  state.demands.push({ group, liquid: alternative.liquid, volumeMicrolitres: Number(volumeBig), allowed });
  state.selected[group] = ref;
  stack.push({
    group: group + 1,
    altIndex: 0,
    undo: { kind: 'liquid', liquid: alternative.liquid, previous, group },
  });
};

function* componentAlternatives(context: {
  recipe: RecipeDef;
  index: ReachIndex;
  prefer: CraftPreference;
  sources: CraftSources;
}): Generator<Combination> {
  const searchContext = { ...context, resultCount: BigInt(context.recipe.result.count) };
  const state: ComponentSearchState = {
    requirements: new Map(),
    demands: [],
    liquidPerUnit: new Map(),
    selected: {},
  };
  const stack: ComponentSearchFrame[] = [{ group: 0, altIndex: 0 }];
  while (stack.length > 0) {
    const frame = stack.at(-1)!;
    if (frame.group === context.recipe.components.length) {
      yield {
        requirements: new Map(state.requirements),
        demands: [...state.demands],
        selected: { ...state.selected },
      };
      popComponentFrame(stack, state);
      continue;
    }
    if (frame.altIndex >= context.recipe.components[frame.group]!.length) {
      popComponentFrame(stack, state);
      continue;
    }
    pushComponentAlternative(searchContext, state, stack, frame);
  }
}

const buildToolChoices = (
  needs: [string, number][],
  index: ReachIndex,
  requirements: ReadonlyMap<string, bigint>,
): ReachEntry[][] => {
  const providers = needs.map(([quality, level]) =>
    (index.qualities.get(quality) ?? []).filter((provider) => provider.level >= level),
  );
  // A type can reserve at most one UID per quality it supplies. Keep that many
  // representatives, not just one: multiple reservations can change greedy stack
  // allocation. At equal quantities/cost, reserve the better-condition/larger-UID
  // members so strictly preferred component members remain available. Condition
  // changes ordering, not provided quality levels (usable providers are already indexed).
  const limits = new Map<string, number>();
  for (const candidates of providers) {
    for (const type of new Set(candidates.map(({ entry }) => entry.item.type))) {
      limits.set(type, (limits.get(type) ?? 0) + 1);
    }
  }
  return providers.map((candidates) => {
    const [free] = candidates
      .filter(({ entry }) => !requirements.has(entry.item.type))
      .sort((a, b) => a.entry.item.uid - b.entry.item.uid);
    const classes = new Map<string, ReachEntry[]>();
    for (const { entry } of candidates) {
      if (!requirements.has(entry.item.type)) {
        continue;
      }
      const key = JSON.stringify([entry.item.type, entry.item.count, entry.handlingTime, isEmpty(entry.item)]);
      const group = classes.get(key) ?? [];
      group.push(entry);
      classes.set(key, group);
    }
    const retained = [...classes.values()].flatMap((group) =>
      group.sort((a, b) => stackTie(b.item, a.item)).slice(0, limits.get(group[0]!.item.type)!),
    );
    return free ? [free.entry, ...retained] : retained;
  });
};

const popToolFrame = (stack: unknown[], selected: CraftPlan['tools']): void => {
  stack.pop();
  if (selected.length > 0) {
    selected.pop();
  }
};

function* toolSelections(
  needs: [string, number][],
  index: ReachIndex,
  requirements: ReadonlyMap<string, bigint>,
): Generator<CraftPlan['tools']> {
  const choices = buildToolChoices(needs, index, requirements);
  // Different quality assignments with the same reserved UIDs have identical
  // future feasibility and allocation. Evaluate each reservation set only once.
  const visited = Array.from({ length: needs.length + 1 }, () => new Set<string>());
  const selected: CraftPlan['tools'][number][] = [];
  const stack: { position: number; choiceIndex: number; checked: boolean }[] = [
    { position: 0, choiceIndex: 0, checked: false },
  ];
  while (stack.length > 0) {
    const frame = stack.at(-1)!;
    if (!frame.checked) {
      frame.checked = true;
      const key = [...new Set(selected.map(({ item }) => item.uid))].sort((a, b) => a - b).join(',');
      if (visited[frame.position]!.has(key)) {
        popToolFrame(stack, selected);
        continue;
      }
      visited[frame.position]!.add(key);
      if (frame.position === needs.length) {
        yield [...selected];
        popToolFrame(stack, selected);
        continue;
      }
    }
    const candidates = choices[frame.position]!;
    if (frame.choiceIndex >= candidates.length) {
      popToolFrame(stack, selected);
      continue;
    }
    const entry = candidates[frame.choiceIndex]!;
    frame.choiceIndex += 1;
    const [quality] = needs[frame.position]!;
    selected.push({ item: entry.item, quality });
    stack.push({ position: frame.position + 1, choiceIndex: 0, checked: false });
  }
}

const allocateCombination = (
  requirements: ReadonlyMap<string, bigint>,
  index: ReachIndex,
  tools: CraftPlan['tools'],
  clockRatio: number,
): Allocation | undefined => {
  const reserved = new Set(tools.map((tool) => tool.item.uid));
  const allocation: Allocation = { components: [], gather: 0 };
  for (const [type, count] of [...requirements].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const picked = allocate(index.byType.get(type) ?? [], count, reserved, clockRatio);
    if (!picked) {
      return undefined;
    }
    allocation.components.push(...picked.components);
    allocation.gather += picked.gather;
  }
  return allocation;
};

export const craftWorkDuration = (
  registry: Registry,
  recipe: RecipeDef,
  character: CraftCharacter,
  workFactorBonus = 0,
): number => {
  const skillLevel = Math.max(
    SKILL_LEVEL_MIN,
    ...recipeSkillRequirements(registry, recipe).map(({ skill }) =>
      skillEffectLevel(character.skills[skill] ?? SKILL_LEVEL_MIN),
    ),
  );
  return (recipe.timeGameMinutes * (1 - workFactorBonus)) / (1 + skillLevel * 0.1);
};

const craftPlan = (
  recipe: RecipeDef,
  snapshot: ReachSnapshot,
  {
    allocation,
    tools,
    character,
    selected,
  }: { allocation: Allocation; tools: CraftPlan['tools']; character: CraftCharacter; selected: CraftPreference },
): CraftPlan => {
  const [workstation] = usableStations(recipe, snapshot);
  const work = craftWorkDuration(snapshot.player.inventory.registry, recipe, character, workstation?.workFactorBonus);
  return {
    kind: 'craft',
    recipe: recipe.id,
    selectedAlternatives: selected,
    liquids: [],
    ...allocation,
    tools,
    ...(workstation ? { workstation: workstation.entity } : {}),
    work,
  };
};

const refusalReason = (
  registry: Registry,
  recipe: RecipeDef,
  prefer: CraftPreference,
  missing: CraftRequirements,
): Refusal | undefined => {
  for (const [number, ref] of Object.entries(prefer)) {
    if (!recipe.components[Number(number)]?.some((alternative) => sameAlternative(ref, alternativeRef(alternative)))) {
      throw new Error(`Invalid alternative for group ${number}`);
    }
  }
  if (missing.knowledge) {
    return coreRefusal(registry, 'recipeUnknown');
  }
  const equipment = equipmentRefusal(registry, missing);
  if (equipment) {
    return equipment;
  }
  if (missing.workstation) {
    return missing.stationRefusal ?? coreRefusal(registry, 'workstationNotInReach');
  }
  return missing.heatRefusal;
};

const componentRefusal = (snapshot: ReachSnapshot, status: CraftRequirements, prefer: CraftPreference): Refusal => {
  const { registry } = snapshot.player.inventory;
  const shortage = status.components.find(
    ({ group, alternatives }) =>
      !alternatives.some(
        (candidate) =>
          (prefer[group] === undefined || sameAlternative(prefer[group]!, candidate)) &&
          candidate.available >= candidate.needed,
      ),
  );
  const alternative = shortage?.alternatives.find(
    (candidate) => prefer[shortage.group] === undefined || sameAlternative(prefer[shortage.group]!, candidate),
  );
  if (alternative?.kind === 'liquid') {
    return coreRefusal(registry, 'craftLiquidShort', { liquid: registry.liquids.get(alternative.liquid)!.name });
  }
  if (alternative?.kind === 'item') {
    return coreRefusal(registry, 'componentsShort', {
      count: countText(alternative.needed),
      item: registry.items.get(alternative.item)!.name.toLowerCase(),
      found: countText(alternative.available),
    });
  }
  return coreRefusal(registry, Object.keys(prefer).length > 0 ? 'preferredCompete' : 'componentsCompete');
};

/** Shared equipment/knowledge/skill admission; components are held in escrow on Continue. */
export const admissionRefusal = (
  recipe: RecipeDef,
  snapshot: ReachSnapshot,
  character: CraftCharacter,
): Refusal | undefined =>
  refusalReason(snapshot.player.inventory.registry, recipe, {}, equipmentStatus(recipe, snapshot, character));

/**
 * The consumable fill a craft draws over `durationGameSeconds`, one draw per tool with a consumable slot it uses, or
 * why no such tool holds enough. A quality a workstation or a tool without a slot meets draws nothing, and a tool
 * already drawing for one quality serves any other it provides without drawing again, since it draws for the craft's
 * time, not per quality.
 */
export const craftFuel = (
  recipe: RecipeDef,
  snapshot: ReachSnapshot,
  durationGameSeconds: number,
): { tool: Item; amount: number }[] | string => {
  const { registry } = snapshot.player.inventory;
  const index = indexCraftReach(snapshot, recipe.consumeFitted);
  const span = gameSeconds(durationGameSeconds);
  const spends: { tool: Item; amount: number }[] = [];
  for (const [quality, level] of Object.entries(recipe.qualities).sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (snapshot.workstations.some((station) => (station.qualities[quality] ?? 0) >= level)) {
      continue;
    }
    const providers = (index.qualities.get(quality) ?? [])
      .filter((provider) => provider.level >= level)
      .map(({ entry }) => entry.item);
    if (providers.length === 0 || providers.some((provider) => !registry.items.get(provider.type)?.consumableSlot)) {
      continue;
    }
    if (spends.some((spend) => providers.includes(spend.tool))) {
      continue;
    }
    const tool = providers.find((candidate) =>
      consumableCovers(registry, candidate, drainOver(registry, candidate, span)),
    );
    if (!tool) {
      return consumableRefusal(registry, providers);
    }
    spends.push({ tool, amount: drainOver(registry, tool, span) });
  }
  return spends;
};

export const stationMatches = (recipe: RecipeDef, station: ReachSnapshot['workstations'][number]): boolean =>
  Boolean(recipe.workstation) && station.id === recipe.workstation;

/** Native recipe validator caps alternative combinations at 1,024. */
export const planCraft = (
  recipe: RecipeDef,
  snapshot: ReachSnapshot,
  character: CraftCharacter,
  { prefer = {}, sources = {} }: CraftSelection = {},
): CraftResult => {
  const index = indexCraftReach(snapshot, recipe.consumeFitted);
  const status = requirementStatus(recipe, snapshot, character);
  const missing: CraftMissing = {
    ...status,
    reason: '',
    skills: status.skills.filter(({ available, required }) => available < required),
    qualities: status.qualities.filter(({ available, required }) => available < required),
  };
  const refusal = (value: Refusal): CraftResult => ({ missing: { ...missing, reason: value.reason }, refusal: value });
  const requirementReason = refusalReason(snapshot.player.inventory.registry, recipe, prefer, missing);
  if (requirementReason) {
    return refusal(requirementReason);
  }

  const cache = cachedPlans(snapshot, recipe);
  const skillKey = recipeSkillRequirements(snapshot.player.inventory.registry, recipe)
    .sort((a, b) => compareCodeUnits(a.skill, b.skill))
    .map(({ skill }) => [skill, skillEffectLevel(character.skills[skill] ?? SKILL_LEVEL_MIN)]);
  const key = JSON.stringify([
    Object.entries(prefer).sort(([a], [b]) => Number(a) - Number(b)),
    Object.entries(sources).sort(([a], [b]) => Number(a) - Number(b)),
    skillKey,
    // Power comes and goes without the snapshot changing.
    usableStations(recipe, snapshot).map(({ entity }) => entity.uid),
  ]);
  const componentReason = componentRefusal(snapshot, status, prefer);
  const componentFailure = (): CraftResult => {
    // Blame the selected vessels only if the craft is feasible without that restriction.
    const sourcesShort =
      Object.keys(sources).length > 0 && 'plan' in planCraft(recipe, snapshot, character, { prefer });
    return refusal(
      sourcesShort ? coreRefusal(snapshot.player.inventory.registry, 'craftSourcesShort') : componentReason,
    );
  };
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached ? { plan: copyPlan(cached) } : componentFailure();
  }
  const best = bestCraftAllocation({ recipe, snapshot, index, character }, { prefer, sources });
  cache.set(key, best ?? null);
  return best ? { plan: copyPlan(best) } : componentFailure();
};

const liquidGather = (liquids: CraftLiquid[], allocation: Allocation, snapshot: ReachSnapshot): number => {
  const handled = new Set(allocation.components.map(({ item }) => item.uid));
  let gather = 0;
  for (const source of liquids.flatMap((draw) => draw.sources)) {
    if (handled.has(source.item.uid)) {
      continue;
    }
    handled.add(source.item.uid);
    const entry = snapshot.entries.find(({ item }) => item === source.item)!;
    gather += gatherGameSeconds(entry.handlingTime, snapshot.player.clock.ratio);
  }
  return gather;
};
const bestCraftAllocation = (
  {
    recipe,
    snapshot,
    index,
    character,
  }: { recipe: RecipeDef; snapshot: ReachSnapshot; index: ReachIndex; character: CraftCharacter },
  { prefer, sources }: { prefer: CraftPreference; sources: CraftSources },
): CraftPlan | undefined => {
  let best: CraftPlan | undefined;
  const toolNeeds = Object.entries(recipe.qualities)
    .filter(([quality, level]) => !snapshot.workstations.some((station) => (station.qualities[quality] ?? 0) >= level))
    .sort(([a], [b]) => compareCodeUnits(a, b));
  for (const { requirements, demands, selected } of componentAlternatives({ recipe, prefer, index, sources })) {
    const liquids = allocateLiquids(demands);
    if (!liquids) {
      continue;
    }
    for (const tools of toolSelections(toolNeeds, index, requirements)) {
      const allocation = allocateCombination(requirements, index, tools, snapshot.player.clock.ratio);
      if (!allocation) {
        continue;
      }
      allocation.gather += liquidGather(liquids, allocation, snapshot);
      if (!best || compareAllocation(allocation, best) < 0) {
        best = { ...craftPlan(recipe, snapshot, { allocation, tools, character, selected }), liquids };
      }
    }
  }
  return best;
};
