// Selective composition helpers for TypeScript content modules.
// Emits synchronized craft recipes and intact recovery (disassembly / takeApart) only from
// fixed homogeneous parts, excluding alternative groups and consumables from intact recovery,
// enforcing batch per-unit rounding and wear-reset guards, and keeping irreversible builds on
// strictly lossy salvage.

interface FixedPart {
  readonly item: string;
  readonly count: number;
  /** Maximum count recoverable intact across the whole craft output; defaults to `count`. */
  readonly recoverable?: number;
}

interface RecipeInputChoice {
  readonly item: string;
  readonly count: number;
}

interface RecoverySpec {
  readonly timeGameMinutes: number;
  readonly skill: string;
  readonly qualities: Readonly<Record<string, number>>;
  readonly fractions: readonly number[];
  readonly rounding: 'floor' | 'round' | 'ceil';
}

interface SharedComposition {
  readonly fixedParts: readonly FixedPart[];
  /** Alternative component groups; included in recipe components and never in intact recovery. */
  readonly alternatives?: readonly (readonly RecipeInputChoice[])[];
  /** Consumed inputs (glue, tape, solder, bent fasteners); included in recipe components and never in intact recovery. */
  readonly consumables?: readonly RecipeInputChoice[];
}

interface RecipeBase {
  readonly id: string;
  readonly category: string;
  readonly tags: readonly string[];
  readonly searchTerms?: readonly string[];
  readonly timeGameMinutes: number;
  readonly skills: Readonly<Record<string, number>>;
  readonly qualities: Readonly<Record<string, number>>;
  readonly skillUnlock?: { readonly skill: string; readonly level: number };
  readonly coreStage?: 0 | 1 | 2 | 3;
  readonly workstation?: string | null;
  readonly consumeFitted?: boolean;
}

interface ReversibleItemInput<TItem extends { readonly id: string }> extends SharedComposition {
  readonly item: TItem;
  readonly recipe: RecipeBase & { readonly resultCount?: number };
  readonly recovery: RecoverySpec;
  /**
   * True when the item can wear, drain, or carry resettable state. Degradable reversible items must
   * spend a consumable or lose part of at least one fixed input on intact recovery so craft/disassemble
   * cannot reset wear for free.
   */
  readonly degradable: boolean;
}

interface ReversibleFurnitureInput<TFurniture extends { readonly id: string }> extends SharedComposition {
  readonly furniture: TFurniture;
  readonly recipe: RecipeBase & { readonly placementReviewOrder: 'spot-first' | 'review-first' };
  readonly recovery: RecoverySpec;
  /** Furniture carries breach durability/wear, so defaults to true unless explicitly exempted. */
  readonly degradable?: boolean;
}

interface IrreversibleItemInput<TItem extends { readonly id: string }> extends SharedComposition {
  readonly item: TItem;
  readonly recipe: RecipeBase & { readonly resultCount?: number };
  readonly salvageTimeGameMinutes: number;
  readonly salvage: readonly RecipeInputChoice[];
}

const assertPositiveInt = (value: number, label: string): void => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer, got ${value}`);
  }
};

const assertNonNegativeInt = (value: number, label: string): void => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer, got ${value}`);
  }
};

const assertRecoverySpec = (recovery: RecoverySpec, ownerId: string): void => {
  if (recovery.fractions.length === 0) {
    throw new Error(`"${ownerId}": recovery.fractions must not be empty`);
  }
  for (const fraction of recovery.fractions) {
    if (fraction < 0 || fraction > 1) {
      throw new Error(`"${ownerId}": recovery fraction ${fraction} must be within [0, 1]`);
    }
  }
  for (const [quality, level] of Object.entries(recovery.qualities)) {
    if (!Number.isSafeInteger(level) || level < 1 || level > 5) {
      throw new Error(`"${ownerId}": recovery quality "${quality}" level must be 1..5, got ${level}`);
    }
  }
};

const buildComponents = (spec: SharedComposition, ownerId: string): RecipeInputChoice[][] => {
  const components: RecipeInputChoice[][] = [];
  for (const part of spec.fixedParts) {
    assertPositiveInt(part.count, `"${ownerId}" fixedPart "${part.item}" count`);
    if (part.recoverable !== undefined) {
      assertNonNegativeInt(part.recoverable, `"${ownerId}" fixedPart "${part.item}" recoverable`);
      if (part.recoverable > part.count) {
        throw new Error(
          `"${ownerId}": fixedPart "${part.item}" recoverable (${part.recoverable}) exceeds count (${part.count})`,
        );
      }
    }
    components.push([{ item: part.item, count: part.count }]);
  }
  for (const group of spec.alternatives ?? []) {
    if (group.length < 2) {
      throw new Error(`"${ownerId}": alternative groups must offer at least 2 choices`);
    }
    for (const choice of group) {
      assertPositiveInt(choice.count, `"${ownerId}" alternative "${choice.item}" count`);
    }
    components.push(group.map((choice) => ({ item: choice.item, count: choice.count })));
  }
  for (const consumable of spec.consumables ?? []) {
    assertPositiveInt(consumable.count, `"${ownerId}" consumable "${consumable.item}" count`);
    components.push([{ item: consumable.item, count: consumable.count }]);
  }
  return components;
};

const roundRecovered = (value: number, rounding: RecoverySpec['rounding']): number => {
  if (rounding === 'ceil') {
    return Math.ceil(value);
  }
  if (rounding === 'round') {
    return Math.round(value);
  }
  return Math.floor(value);
};

const aggregateRecoverable = (
  fixedParts: readonly FixedPart[],
  resultCount: number,
  recovery: RecoverySpec,
  ownerId: string,
): {
  yields: { item: string; count: number; fractions: number[]; rounding: RecoverySpec['rounding'] }[];
  lossless: boolean;
} => {
  const totals = new Map<string, { input: number; recoverable: number }>();
  for (const part of fixedParts) {
    const prev = totals.get(part.item) ?? { input: 0, recoverable: 0 };
    totals.set(part.item, {
      input: prev.input + part.count,
      recoverable: prev.recoverable + (part.recoverable ?? part.count),
    });
  }
  const maxFraction = Math.max(...recovery.fractions);
  const yields: { item: string; count: number; fractions: number[]; rounding: RecoverySpec['rounding'] }[] = [];
  let lossless = totals.size > 0;
  for (const [item, { input, recoverable }] of totals) {
    const perUnit = Math.floor(recoverable / resultCount);
    const maxRecoveredTotal = roundRecovered(perUnit * maxFraction, recovery.rounding) * resultCount;
    if (maxRecoveredTotal < input) {
      lossless = false;
    }
    if (perUnit > 0) {
      yields.push({
        item,
        count: perUnit,
        fractions: [...recovery.fractions],
        rounding: recovery.rounding,
      });
    }
  }
  if (yields.length === 0) {
    throw new Error(`"${ownerId}": reversible composition produces zero recoverable per-unit yields`);
  }
  return { yields, lossless };
};

const assertNotLosslessWearReset = (
  ownerId: string,
  degradable: boolean,
  losslessFixed: boolean,
  spec: SharedComposition,
): void => {
  const hasConsumedOrAlt = (spec.consumables?.length ?? 0) > 0 || (spec.alternatives?.length ?? 0) > 0;
  if (degradable && losslessFixed && !hasConsumedOrAlt) {
    throw new Error(
      `"${ownerId}": degradable reversible build cannot recover 100% of inputs without a consumed input or reduced recovery`,
    );
  }
};

const formatQualities = (qualities: Readonly<Record<string, number>>): Record<string, number> => ({ ...qualities });

const recipeOptionals = (recipe: RecipeBase) => ({
  ...(recipe.skillUnlock ? { skillUnlock: { ...recipe.skillUnlock } } : {}),
  ...(recipe.coreStage === undefined ? {} : { coreStage: recipe.coreStage }),
  ...(recipe.workstation === undefined ? {} : { workstation: recipe.workstation }),
  ...(recipe.consumeFitted === undefined ? {} : { consumeFitted: recipe.consumeFitted }),
});

/**
 * Emits a synchronized item definition and craft recipe whose intact `disassembly` recovers only
 * declared fixed parts (bounded per unit for batch crafts) and enforces mandatory recovery qualities.
 */
export function reversibleItem<TItem extends { readonly id: string }>(input: ReversibleItemInput<TItem>) {
  const resultCount = input.recipe.resultCount ?? 1;
  assertPositiveInt(resultCount, `"${input.item.id}" resultCount`);
  assertRecoverySpec(input.recovery, input.item.id);
  const components = buildComponents(input, input.item.id);
  const { yields, lossless } = aggregateRecoverable(input.fixedParts, resultCount, input.recovery, input.item.id);
  assertNotLosslessWearReset(input.item.id, input.degradable, lossless, input);

  const disassembly = {
    timeGameMinutes: input.recovery.timeGameMinutes,
    skill: input.recovery.skill,
    ...(Object.keys(input.recovery.qualities).length > 0
      ? { qualities: formatQualities(input.recovery.qualities) }
      : {}),
    yields,
  };
  const item = { ...input.item, disassembly };
  const recipe = {
    id: input.recipe.id,
    category: input.recipe.category,
    tags: [...input.recipe.tags],
    searchTerms: [...(input.recipe.searchTerms ?? [])],
    result: { item: input.item.id, count: resultCount },
    timeGameMinutes: input.recipe.timeGameMinutes,
    skills: { ...input.recipe.skills },
    qualities: formatQualities(input.recipe.qualities),
    components,
    ...recipeOptionals(input.recipe),
  };
  return { item, recipe };
}

/**
 * Emits a synchronized furniture definition and placement recipe whose intact `takeApart.yield`
 * recovers only declared fixed parts and enforces mandatory recovery qualities.
 */
export function reversibleFurniture<TFurniture extends { readonly id: string }>(
  input: ReversibleFurnitureInput<TFurniture>,
) {
  assertRecoverySpec(input.recovery, input.furniture.id);
  const components = buildComponents(input, input.furniture.id);
  const { yields, lossless } = aggregateRecoverable(input.fixedParts, 1, input.recovery, input.furniture.id);
  assertNotLosslessWearReset(input.furniture.id, input.degradable ?? true, lossless, input);

  const takeApart = {
    yield: {
      timeGameMinutes: input.recovery.timeGameMinutes,
      skill: input.recovery.skill,
      ...(Object.keys(input.recovery.qualities).length > 0
        ? { qualities: formatQualities(input.recovery.qualities) }
        : {}),
      yields,
    },
  };
  const furniture = { ...input.furniture, takeApart };
  const recipe = {
    id: input.recipe.id,
    category: input.recipe.category,
    tags: [...input.recipe.tags],
    searchTerms: [...(input.recipe.searchTerms ?? [])],
    result: { entity: input.furniture.id, count: 1 },
    placementReviewOrder: input.recipe.placementReviewOrder,
    timeGameMinutes: input.recipe.timeGameMinutes,
    skills: { ...input.recipe.skills },
    qualities: formatQualities(input.recipe.qualities),
    components,
    ...recipeOptionals(input.recipe),
  };
  return { furniture, recipe };
}

const restoreCount = (selected: Map<string, number>, item: string, previous: number): void => {
  if (previous === 0) {
    selected.delete(item);
  } else {
    selected.set(item, previous);
  }
};

/**
 * True when `salvageTotals` meets or exceeds every input item of at least one complete component selection
 * across fixed parts, alternatives, and consumables.
 */
const dominatesAnyCompleteSelection = (
  components: readonly (readonly RecipeInputChoice[])[],
  salvageTotals: ReadonlyMap<string, number>,
): boolean => {
  const selected = new Map<string, number>();
  const search = (index: number): boolean => {
    if (index === components.length) {
      return true;
    }
    for (const choice of components[index]!) {
      const previous = selected.get(choice.item) ?? 0;
      const next = previous + choice.count;
      if ((salvageTotals.get(choice.item) ?? 0) < next) {
        continue;
      }
      selected.set(choice.item, next);
      const dominated = search(index + 1);
      restoreCount(selected, choice.item, previous);
      if (dominated) {
        return true;
      }
    }
    return false;
  };
  return search(0);
};

/**
 * Emits an irreversible item build that has no intact `disassembly`, only destructive `salvage`
 * strictly bounded below every complete component selection of the recipe.
 */
export function irreversibleItem<TItem extends { readonly id: string; readonly disassembly?: never }>(
  input: IrreversibleItemInput<TItem>,
) {
  const resultCount = input.recipe.resultCount ?? 1;
  assertPositiveInt(resultCount, `"${input.item.id}" resultCount`);
  if ('disassembly' in input.item && input.item.disassembly !== undefined) {
    throw new Error(`"${input.item.id}": irreversible item cannot carry intact disassembly`);
  }
  if (input.salvage.length === 0) {
    throw new Error(`"${input.item.id}": irreversible salvage must emit at least one output`);
  }
  const components = buildComponents(input, input.item.id);
  if (components.length === 0) {
    throw new Error(`"${input.item.id}": irreversible recipe must declare at least one component`);
  }
  const salvageTotals = new Map<string, number>();
  for (const row of input.salvage) {
    assertPositiveInt(row.count, `"${input.item.id}" salvage "${row.item}" count`);
    salvageTotals.set(row.item, (salvageTotals.get(row.item) ?? 0) + row.count * resultCount);
  }
  if (dominatesAnyCompleteSelection(components, salvageTotals)) {
    throw new Error(
      `"${input.item.id}": irreversible salvage must be strictly lossy against every recipe component selection`,
    );
  }

  const item = {
    ...input.item,
    salvageTimeGameMinutes: input.salvageTimeGameMinutes,
    salvage: input.salvage.map((row) => ({ item: row.item, count: row.count })),
  };
  const recipe = {
    id: input.recipe.id,
    category: input.recipe.category,
    tags: [...input.recipe.tags],
    searchTerms: [...(input.recipe.searchTerms ?? [])],
    result: { item: input.item.id, count: resultCount },
    timeGameMinutes: input.recipe.timeGameMinutes,
    skills: { ...input.recipe.skills },
    qualities: formatQualities(input.recipe.qualities),
    components,
    ...recipeOptionals(input.recipe),
  };
  return { item, recipe };
}
