// Static type reachability, not an inventory/quantity/seed or whole-game solver.

import { claimed } from './capabilities.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { FurnitureDef, RecipeDef, Registry } from './content.ts';
import { disassemblyOutputs } from './disassembly.ts';
import { scenarioSources } from './scenarioComposition.ts';
import type { StartDef } from './schema/starts.ts';
import type { ScenarioDef, SiteLayoutDef } from './schema.ts';
import { ordinarySpawnWeights } from './settlementSpawns.ts';
import { startSkills } from './startState.ts';
import { type CompiledTemplate, compileMapPiece, compileTemplate, kitSlotChoices } from './templates.ts';
import { fallenWith, needsLiftingGear } from './vehicleBlueprint.ts';
import { type HandSet, mostItCouldLose, surelyGone } from './vehicleState.ts';

interface RecipeDiagnostic {
  recipe: string;
  /** Suffix of the winning recipe's origin path. */
  path: string;
  message: string;
}

/** Walk only positive-probability, positive-count loot, once per table. */
export const addLoot = (registry: Registry, roots: ReadonlySet<string>): Set<string> => {
  const items = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) {
      return;
    }
    visited.add(id);
    const table = registry.loot.get(id);
    if (!table || table.rolls[1] === 0) {
      return;
    }
    for (const entry of table.entries) {
      if (entry.table !== undefined) {
        visit(entry.table);
      } else if (entry.item !== undefined && (entry.count?.[1] ?? 1) > 0) {
        items.add(entry.item);
      }
    }
  };
  for (const root of roots) {
    visit(root);
  }
  return items;
};

const liquidReady = (registry: Registry, items: ReadonlySet<string>, liquid: string): boolean =>
  [...items].some((id) => {
    const contents = registry.items.get(id)?.vessel?.initialContents;
    return contents?.kind === 'filled' && contents.liquid === liquid;
  });
const inputsReady = (registry: Registry, recipe: RecipeDef, items: ReadonlySet<string>): boolean =>
  recipe.components.every((group) =>
    group.some((component) =>
      'item' in component ? items.has(component.item) : liquidReady(registry, items, component.liquid),
    ),
  );

const CALIBRE_SLUG_CHARACTERS = new Map([
  ['.', '_d_'],
  ['-', '_h_'],
  ['_', '_u_'],
]);
const spentCaseId = (calibre: string): string =>
  `spent_case_${[...calibre].map((character) => CALIBRE_SLUG_CHARACTERS.get(character) ?? character).join('')}`;

const addFirearmOutput = (registry: Registry, item: string | undefined, items: Set<string>): void => {
  const definition = registry.items.get(item ?? '');
  const gun = registry.models.get(definition?.model ?? '')?.gun;
  if (definition?.firearm && gun?.calibre) {
    items.add(spentCaseId(gun.calibre));
  }
};

const addItemOutputs = (registry: Registry, items: Set<string>): void => {
  for (const id of items) {
    const item = registry.items.get(id);
    for (const output of [item?.unpack?.item, item?.serving?.empty, item?.packaging?.holder]) {
      if (output !== undefined) {
        items.add(output);
      }
    }
    // A default attachment arrives fitted to its host and comes off it as its own item.
    const gun = registry.models.get(item?.model ?? '')?.gun;
    addFirearmOutput(registry, id, items);
    for (const fitted of gun?.attachments ?? []) {
      const child = [...registry.items.values()].find(
        (candidate) => registry.models.get(candidate.model ?? '')?.gun?.attachment?.id === fitted.id,
      );
      if (child) {
        items.add(child.id);
      }
    }
  }
};

interface QualitySources {
  registry: Registry;
  items: ReadonlySet<string>;
  workstationQualities: ReadonlyMap<string, number>;
}

const qualityReady = (
  { registry, items, workstationQualities }: QualitySources,
  quality: string,
  level: number,
): boolean =>
  (workstationQualities.get(quality) ?? 0) >= level ||
  [...items].some((id) => (registry.items.get(id)?.tool?.qualities[quality] ?? 0) >= level);

interface ClosureInput {
  registry: Registry;
  recipes: readonly RecipeDef[];
  found: ReadonlySet<string>;
  tools: boolean;
  knowledge: ReadonlySet<string>;
  skills: ReadonlyMap<string, number>;
  workstationQualities: ReadonlyMap<string, number>;
}

const addDisassemblyOutputs = (registry: Registry, items: Set<string>) => {
  for (const id of items) {
    const definition = registry.items.get(id);
    if (!definition) {
      continue;
    }
    const topSkill = Math.max(
      0,
      ...(definition.disassembly?.yields.map(({ fractions }) => fractions.length - 1) ?? []),
    );
    for (const output of disassemblyOutputs(definition, topSkill)) {
      items.add(output.item);
    }
  }
};

/** Both closures start at loot, never at declared recipe results. Tools gate only the second. */
const closure = ({
  registry,
  recipes,
  found,
  tools,
  knowledge,
  skills,
  workstationQualities,
}: ClosureInput): Set<string> => {
  const items = new Set(found);
  let previous: number;
  do {
    previous = items.size;
    addItemOutputs(registry, items);
    addDisassemblyOutputs(registry, items);
    for (const recipe of recipes) {
      if (
        recipe.kind !== 'repair' &&
        'item' in recipe.result &&
        knowledge.has(recipe.id) &&
        Object.entries(recipe.skills).every(
          ([role, level]) => !claimed(registry.skills, role) || (skills.get(role) ?? 0) >= level,
        ) &&
        inputsReady(registry, recipe, items) &&
        (!tools ||
          Object.entries(recipe.qualities).every(([quality, level]) =>
            qualityReady({ registry, items, workstationQualities }, quality, level),
          ))
      ) {
        items.add(recipe.result.item);
      }
    }
  } while (items.size !== previous);
  return items;
};

const addWorkstationSource = (
  workstation: FurnitureDef['workstation'],
  workstations: Set<string>,
  workstationQualities: Map<string, number>,
): void => {
  if (!workstation) {
    return;
  }
  workstations.add(workstation.id);
  for (const [quality, level] of Object.entries(workstation.qualities)) {
    workstationQualities.set(quality, Math.max(workstationQualities.get(quality) ?? 0, level));
  }
};

const authoredFixedLootItems = (layouts: readonly SiteLayoutDef[]): Set<string> => {
  const items = new Set<string>();
  for (const layout of layouts) {
    for (const building of layout.buildings) {
      for (const override of building.fixedLoot ?? []) {
        for (const fixed of override.items) {
          items.add(fixed.item);
        }
      }
    }
  }
  return items;
};

const worldActorTypes = (
  registry: Registry,
  layouts: readonly SiteLayoutDef[],
  scenarios: Iterable<ScenarioDef>,
): Set<string> => {
  const types = new Set(layouts.flatMap((layout) => layout.actors.map((spawn) => spawn.type)));
  const populations = [...scenarios].flatMap((scenario) =>
    scenario.kind === 'assembledCity' ? [scenario.population] : [],
  );
  let usesProvider = populations.some((population) => population.hordes > 0);
  for (const horde of layouts.flatMap((layout) => layout.hordes ?? [])) {
    if (horde.type === undefined) {
      usesProvider = true;
    } else {
      types.add(horde.type);
    }
  }
  if (usesProvider) {
    const provider = claimed(registry.actors, 'settlementHorde');
    if (provider) {
      types.add(provider.id);
    }
  }
  if (populations.some((population) => population.settlementPressure)) {
    for (const [type, weight] of ordinarySpawnWeights(registry)) {
      if (weight > 0) {
        types.add(type);
      }
    }
  }
  return types;
};

export interface ReachabilityScope {
  /** Site ids whose authored sources are included; absent means every playable site. */
  readonly sites?: ReadonlySet<string>;
  /** Start rows whose placements add their building and promised stock; absent means every start. */
  readonly starts?: readonly StartDef[];
  /** Recipes diagnosed and craftable in this scope; absent means every authored recipe. */
  readonly recipes?: ReadonlySet<string>;
  readonly items?: ReadonlySet<string>;
  readonly skills?: ReadonlyMap<string, number>;
  /**
   * World sources compiled by earlier checks over the same unchanged registry, filled as this check compiles more.
   * Checking each start compiles the same sources again, which dominates a validate run without it.
   */
  readonly compiled?: Map<string, CompiledTemplate | undefined>;
}

const compileSource = (registry: Registry, id: string): CompiledTemplate | undefined => {
  const template = registry.templates.get(id);
  if (template) {
    return compileTemplate(registry, template);
  }
  const piece = registry.mapPieces.get(id);
  return piece ? compileMapPiece(registry, piece) : undefined;
};

const compiledSource = (
  registry: Registry,
  id: string,
  compiled: Map<string, CompiledTemplate | undefined> | undefined,
): CompiledTemplate | undefined => {
  if (compiled?.has(id)) {
    return compiled.get(id);
  }
  const source = compileSource(registry, id);
  compiled?.set(id, source);
  return source;
};

const assemblySourceIds = (registry: Registry, id: string): string[] => {
  const assembly = registry.mapAssemblies.get(id);
  return assembly
    ? assembly.slots.flatMap((slot) =>
        kitSlotChoices(registry, slot)
          .filter(({ weight }) => weight > 0)
          .map(({ ref }) => ref.id),
      )
    : [];
};

const sourceTemplates = (
  registry: Registry,
  ids: Iterable<string>,
  compiled: Map<string, CompiledTemplate | undefined> | undefined,
) => {
  const templates: CompiledTemplate[] = [];
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) {
      return;
    }
    visited.add(id);
    const source = compiledSource(registry, id, compiled);
    if (source) {
      templates.push(source);
      return;
    }
    for (const child of assemblySourceIds(registry, id)) {
      visit(child);
    }
  };
  for (const id of ids) {
    visit(id);
  }
  return templates;
};

interface WorldSourceAccumulator {
  roots: Set<string>;
  placed: Set<string>;
  workstations: Set<string>;
  workstationQualities: Map<string, number>;
  actorTypes: Set<string>;
}

/** Whether some work takes the fitted part off: it offers one, and the job would not refuse it for its weight. */
const takenOffByWork = (
  registry: Registry,
  { part, service }: { readonly part: string; readonly service?: unknown },
): boolean => {
  const role = registry.items.get(part)?.vehicle;
  const offered = service !== undefined || (role?.addon !== undefined && role.service !== undefined);
  return offered && !(role && needsLiftingGear(registry, part));
};

/** The fittings every draw of a parked vehicle lacks, and those any draw may lack. */
const goneFrom = (
  registry: Registry,
  state: Parameters<typeof surelyGone>[1] | undefined,
  blueprint: Parameters<typeof surelyGone>[2],
  hand: HandSet,
): { readonly sure: ReadonlySet<string>; readonly possible: ReadonlySet<string> } => {
  if (!state) {
    const gone = fallenWith(blueprint.fittings, hand.removed ?? []);
    return { sure: gone, possible: gone };
  }
  return {
    sure: surelyGone(registry, state, blueprint, hand),
    possible: mostItCouldLose(registry, state, blueprint, hand),
  };
};

/** What the holders rest on, all the way down. */
const heldUnder = (
  fittings: readonly { readonly id: string; readonly supportedBy: readonly string[] }[],
  holders: readonly { readonly supportedBy: readonly string[] }[],
): ReadonlySet<string> => {
  const held = new Set<string>();
  const hold = ({ supportedBy }: (typeof holders)[number]) => {
    for (const under of fittings.filter(({ id }) => supportedBy.includes(id) && !held.has(id))) {
      held.add(under.id);
      hold(under);
    }
  };
  holders.forEach(hold);
  return held;
};

/**
 * A parked vehicle is a source of the parts some work takes off it and its state may leave on, and of the kit they may
 * carry. A part no work takes off, or only lifting gear would, is none, on a running vehicle too, and so is one held
 * under such a part that every draw leaves on.
 */
const addVehicleSources = (
  registry: Registry,
  vehicle: HandSet & { readonly blueprint: string; readonly state?: string | undefined },
  sources: WorldSourceAccumulator,
): void => {
  const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint);
  if (!blueprint) {
    return;
  }
  const state = vehicle.state === undefined ? undefined : registry.vehicleStates.get(vehicle.state);
  const { sure: gone, possible: mayBeGone } = goneFrom(registry, state, blueprint, vehicle);
  const left = blueprint.fittings.filter(({ id }) => !gone.has(id));
  const worked = (fitting: (typeof left)[number]) => takenOffByWork(registry, fitting);
  // A part the state may have taken is not sure to be in the way of what it rests on.
  const held = heldUnder(
    left,
    left.filter((fitting) => !(worked(fitting) || mayBeGone.has(fitting.id))),
  );
  for (const fitting of left) {
    if (worked(fitting) && !held.has(fitting.id)) {
      sources.placed.add(fitting.part);
    }
    if ((state?.kit ?? 1) > 0) {
      for (const item of Object.values(fitting.stowed ?? {})) {
        sources.placed.add(item);
      }
    }
  }
};

const addPieceSources = (registry: Registry, template: CompiledTemplate, sources: WorldSourceAccumulator): void => {
  for (const piece of template.pieces) {
    if (piece.loot !== undefined) {
      sources.roots.add(piece.loot);
    }
    for (const item of piece.items ?? []) {
      sources.placed.add(item.item);
    }
    addWorkstationSource(
      registry.furniture.get(piece.furniture)?.workstation,
      sources.workstations,
      sources.workstationQualities,
    );
  }
};

const addGroundLootSources = (template: CompiledTemplate, sources: WorldSourceAccumulator): void => {
  for (const point of template.groundLoot ?? []) {
    if (point.supply.kind === 'table') {
      sources.roots.add(point.supply.table);
    } else if (point.supply.kind === 'fixed') {
      for (const item of point.supply.items) {
        sources.placed.add(item.item);
      }
      if (point.supply.table !== undefined) {
        sources.roots.add(point.supply.table);
      }
    }
  }
};

const addTemplateSources = (registry: Registry, template: CompiledTemplate, sources: WorldSourceAccumulator): void => {
  addPieceSources(registry, template, sources);
  addGroundLootSources(template, sources);
  for (const vehicle of template.vehicles ?? []) {
    addVehicleSources(registry, vehicle, sources);
  }
  for (const marker of template.spawns.filter((spawn) => spawn.chance > 0)) {
    sources.actorTypes.add(marker.actor);
  }
};

/** A home showcase's props: their fixture stock and the workstation a prop provides. */
const addShowroomSources = (registry: Registry, layout: SiteLayoutDef, sources: WorldSourceAccumulator): void => {
  for (const slot of layout.showroom?.slots ?? []) {
    addWorkstationSource(
      registry.furniture.get(slot.furniture)?.workstation,
      sources.workstations,
      sources.workstationQualities,
    );
    for (const item of slot.items ?? []) {
      sources.placed.add(item.item);
    }
  }
};

const worldSources = (registry: Registry, scope: ReachabilityScope = {}) => {
  const roots = new Set<string>();
  const placed = new Set<string>();
  const workstations = new Set<string>();
  const workstationQualities = new Map<string, number>();
  const selected = (id: string) => scope.sites === undefined || scope.sites.has(id);
  const authoredLayouts = [...registry.layouts.values()].filter((layout) => !layout.demo && selected(layout.id));
  // A validated start's home site stays its world source even as a demo showcase: its buildings and
  // showroom stock are what that start plays beside, while demo keeps the layout out of every other
  // start's world.
  const homeLayouts = [
    ...new Set(
      (scope.starts ?? []).flatMap(({ site }) => {
        const layout = registry.layouts.get(site);
        return layout?.demo ? [layout] : [];
      }),
    ),
  ];
  const layouts = [...authoredLayouts, ...homeLayouts];
  const scenarios = [...registry.scenarios.values()].filter((scenario) => selected(scenario.id));
  const sources: WorldSourceAccumulator = {
    roots,
    placed,
    workstations,
    workstationQualities,
    actorTypes: worldActorTypes(registry, layouts, scenarios),
  };
  const authoredTemplates = layouts.flatMap((layout) => layout.buildings.map(({ template }) => template));
  const scenarioContent = scenarioSources(registry, scenarios, scope.starts);
  // Compilation follows every positive-weight kit alternative, not unused palette declarations.
  for (const template of sourceTemplates(
    registry,
    new Set([...authoredTemplates, ...scenarioContent.templates]),
    scope.compiled,
  )) {
    addTemplateSources(registry, template, sources);
  }
  for (const id of sources.actorTypes) {
    const loot = registry.actors.get(id)?.loot;
    if (loot !== undefined) {
      roots.add(loot);
    }
  }
  const rolled = addLoot(registry, roots);
  for (const item of authoredFixedLootItems(layouts)) {
    placed.add(item);
  }
  for (const fixed of scenarioContent.fixedLoot.flatMap((source) => source.items)) {
    placed.add(fixed.item);
  }
  for (const vehicle of [...layouts.flatMap((layout) => layout.vehicles ?? []), ...scenarioContent.vehicles]) {
    addVehicleSources(registry, vehicle, sources);
  }
  for (const layout of homeLayouts) {
    addShowroomSources(registry, layout, sources);
  }
  const found = new Set([...rolled, ...placed, ...(scope.items ?? [])]);
  addItemOutputs(registry, found);
  return { found, placed, rolled, workstations, workstationQualities };
};

interface RecipeDiagnosticContext {
  registry: Registry;
  recipes: readonly RecipeDef[];
  components: ReadonlySet<string>;
  toolReachable: ReadonlySet<string>;
  workstations: ReadonlySet<string>;
  workstationQualities: ReadonlyMap<string, number>;
  knowledge: ReadonlySet<string>;
  skills: ReadonlyMap<string, number>;
}

const knowledgeIssues = (recipe: RecipeDef, knowledge: ReadonlySet<string>): RecipeDiagnostic[] =>
  knowledge.has(recipe.id)
    ? []
    : [
        {
          recipe: recipe.id,
          path: recipe.skillUnlock ? '.skillUnlock' : '.knowledge',
          message: `recipe "${recipe.id}" has no knowledge source: not in the supplied starting recipe roots; no reachable book teaches it; ${
            recipe.skillUnlock
              ? `unlock at "${recipe.skillUnlock.skill}" level ${recipe.skillUnlock.level} has no reachable practice source for "${recipe.skillUnlock.skill}"`
              : 'recipe names no skill unlock'
          }`,
        },
      ];

const componentIssues = (registry: Registry, recipe: RecipeDef, components: ReadonlySet<string>): RecipeDiagnostic[] =>
  recipe.components.flatMap((group, groupIndex) =>
    group.flatMap((component, alternativeIndex) => {
      const kind = 'item' in component ? 'item' : 'liquid';
      const id = 'item' in component ? component.item : component.liquid;
      const ready =
        'item' in component ? components.has(component.item) : liquidReady(registry, components, component.liquid);
      return ready
        ? []
        : [
            {
              recipe: recipe.id,
              path: `.components[${groupIndex}][${alternativeIndex}].${kind}`,
              message: `${kind} "${id}" is neither found nor craftable`,
            },
          ];
    }),
  );

const skillIssues = (
  registry: Registry,
  recipe: RecipeDef,
  skills: ReadonlyMap<string, number>,
): RecipeDiagnostic[] => {
  const issues: RecipeDiagnostic[] = [];
  for (const [skill, level] of Object.entries(recipe.skills)) {
    if (claimed(registry.skills, skill) && (skills.get(skill) ?? 0) < level) {
      issues.push({
        recipe: recipe.id,
        path: `.skills.${skill}`,
        message: `no reachable practice source can raise "${skill}" to level ${level}`,
      });
    }
  }
  return issues;
};

const qualityIssues = (
  recipe: RecipeDef,
  { registry, toolReachable, workstationQualities }: RecipeDiagnosticContext,
): RecipeDiagnostic[] => {
  const issues: RecipeDiagnostic[] = [];
  for (const [quality, level] of Object.entries(recipe.qualities)) {
    if (!qualityReady({ registry, items: toolReachable, workstationQualities }, quality, level)) {
      issues.push({
        recipe: recipe.id,
        path: `.qualities.${quality}`,
        message: `no reachable tool or placed workstation provides "${quality}" level ${level} without bootstrapping its own requirements`,
      });
    }
  }
  return issues;
};

const workstationIssues = (recipe: RecipeDef, workstations: ReadonlySet<string>): RecipeDiagnostic[] => {
  if (typeof recipe.workstation !== 'string' || workstations.has(recipe.workstation)) {
    return [];
  }
  return [
    {
      recipe: recipe.id,
      path: '.workstation',
      message: `workstation "${recipe.workstation}" is not placed in a playable world`,
    },
  ];
};

const recipeDiagnostics = (context: RecipeDiagnosticContext): { issues: RecipeDiagnostic[] } => {
  const issues: RecipeDiagnostic[] = [];
  for (const recipe of context.recipes) {
    issues.push(
      ...knowledgeIssues(recipe, context.knowledge),
      ...componentIssues(context.registry, recipe, context.components),
      ...skillIssues(context.registry, recipe, context.skills),
      ...qualityIssues(recipe, context),
      ...workstationIssues(recipe, context.workstations),
    );
  }
  return { issues };
};

const canPracticeRecipe = (
  recipe: RecipeDef,
  {
    registry,
    tools,
    skills,
    knowledge,
    workstations,
    workstationQualities,
  }: {
    registry: Registry;
    tools: ReadonlySet<string>;
    skills: ReadonlyMap<string, number>;
    knowledge: ReadonlySet<string>;
    workstations: ReadonlySet<string>;
    workstationQualities: ReadonlyMap<string, number>;
  },
): boolean =>
  knowledge.has(recipe.id) &&
  inputsReady(registry, recipe, tools) &&
  Object.entries(recipe.skills).every(
    ([role, level]) => !claimed(registry.skills, role) || (skills.get(role) ?? 0) >= level,
  ) &&
  Object.entries(recipe.qualities).every(([quality, level]) =>
    qualityReady({ registry, items: tools, workstationQualities }, quality, level),
  ) &&
  (typeof recipe.workstation !== 'string' || workstations.has(recipe.workstation));

const knownRecipes = (
  registry: Registry,
  recipes: readonly RecipeDef[],
  found: ReadonlySet<string>,
  known: ReadonlySet<string>,
) => {
  const knowledge = new Set(known);
  for (const recipe of recipes) {
    if (recipe.skillUnlock && (!claimed(registry.skills, recipe.skillUnlock.skill) || recipe.skillUnlock.level === 0)) {
      knowledge.add(recipe.id);
    }
  }
  for (const item of found) {
    for (const recipe of registry.items.get(item)?.book?.recipes ?? []) {
      knowledge.add(recipe);
    }
  }
  return knowledge;
};

interface ReachableKnowledgeAndSkillsContext {
  registry: Registry;
  recipes: readonly RecipeDef[];
  found: ReadonlySet<string>;
  workstations: ReadonlySet<string>;
  workstationQualities: ReadonlyMap<string, number>;
  known: ReadonlySet<string>;
  startingSkills: ReadonlyMap<string, number>;
}

const addPracticeSkills = (registry: Registry, recipe: RecipeDef, skills: Map<string, number>): boolean => {
  let changed = false;
  for (const role of Object.keys(recipe.skills)) {
    if (claimed(registry.skills, role) && skills.get(role) !== Number.POSITIVE_INFINITY) {
      skills.set(role, Number.POSITIVE_INFINITY);
      changed = true;
    }
  }
  return changed;
};

const reachableKnowledgeAndSkills = ({
  registry,
  recipes,
  found,
  workstations,
  workstationQualities,
  known,
  startingSkills,
}: ReachableKnowledgeAndSkillsContext) => {
  const knowledge = knownRecipes(registry, recipes, found, known);
  const skills = new Map(startingSkills);
  let changed: boolean;
  do {
    changed = false;
    const previousKnowledge = knowledge.size;
    const tools = closure({ registry, recipes, found, tools: true, knowledge, skills, workstationQualities });
    for (const recipe of recipes) {
      if (!canPracticeRecipe(recipe, { registry, tools, skills, knowledge, workstations, workstationQualities })) {
        continue;
      }
      changed = addPracticeSkills(registry, recipe, skills) || changed;
    }
    for (const recipe of recipes) {
      if (recipe.skillUnlock && (skills.get(recipe.skillUnlock.skill) ?? 0) >= recipe.skillUnlock.level) {
        knowledge.add(recipe.id);
      }
    }
    changed ||= knowledge.size !== previousKnowledge;
  } while (changed);
  return { knowledge, skills };
};

export const checkReachability = (
  registry: Registry,
  known: ReadonlySet<string> = new Set(),
  scope?: ReachabilityScope,
) => {
  const recipes =
    scope?.recipes === undefined
      ? [...registry.recipes.values()]
      : [...registry.recipes.values()].filter(({ id }) => scope.recipes!.has(id));
  const { found, placed, rolled, workstations, workstationQualities } = worldSources(registry, scope);
  const { knowledge, skills } = reachableKnowledgeAndSkills({
    registry,
    recipes,
    found,
    workstations,
    workstationQualities,
    known,
    startingSkills: scope?.skills ?? new Map(),
  });
  const components = closure({ registry, recipes, found, tools: false, knowledge, skills, workstationQualities });
  const toolReachable = closure({ registry, recipes, found, tools: true, knowledge, skills, workstationQualities });
  const { issues } = recipeDiagnostics({
    registry,
    recipes,
    components,
    toolReachable,
    workstations,
    workstationQualities,
    knowledge,
    skills,
  });
  const eligible = [...registry.itemEconomy.values()].filter((row) => !row.notLoot).map((row) => row.id);
  return {
    found,
    placed,
    rolled,
    components,
    toolReachable,
    workstations,
    issues,
    count: eligible.filter((id) => components.has(id)).length,
    defined: eligible.length,
    unreachable: eligible.filter((id) => !components.has(id)).sort(compareCodeUnits),
  };
};

export const checkStartReachability = (registry: Registry, start: StartDef, scope: ReachabilityScope = {}) =>
  checkReachability(registry, new Set(start.recipes), {
    ...scope,
    starts: [start],
    items: new Set(
      start.kit.flatMap((entry) => [
        entry.item,
        ...(entry.cartridges ?? []),
        ...(entry.cylinder?.chambers.flatMap((chamber) => (chamber.state === 'round' ? [chamber.roundType] : [])) ??
          []),
      ]),
    ),
    skills: new Map(
      Object.entries(startSkills(registry.skills, start)).flatMap(([id, level]) => {
        const role = registry.skills.get(id)?.capability;
        return role ? [[role, level] as const] : [];
      }),
    ),
  });
