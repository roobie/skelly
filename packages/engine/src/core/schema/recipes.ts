import {
  array,
  check,
  finite,
  integer,
  literal,
  maxValue,
  minValue,
  nonEmpty,
  nullable,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
  union,
  boolean as vBoolean,
} from 'valibot';
import { SKILL_LEVEL_LEGENDARY, SKILL_LEVEL_MIN } from '../skillLevels.ts';
import { capabilitySelection } from './capability.ts';
import { ItemCountSchema, LiquidAmountSchema } from './items.ts';
import { Count, Id, Name, NonNegative, Positive, PositiveGameMinutes, SkillLevel } from './primitives.ts';

/** Maximum admitted component-alternative combinations per authored recipe (`../content.ts`, `fileIssues`). */
export const RECIPE_COMBINATION_CAP = 1024n;

const RecipeInputSchema = union([ItemCountSchema, LiquidAmountSchema]);

export const RecipeCategorySchema = strictObject({
  id: Id,
  label: Name,
  parent: optional(Id),
  order: pipe(number(), finite()),
});

export const RecipeTagSchema = strictObject({
  id: Id,
  label: Name,
  searchTerms: array(Name),
});

/** What the character calls the tool a quality asks for; the quality's id is not player text. */
export const ToolQualitySchema = strictObject({
  id: Id,
  name: Name,
});

export const PLACEMENT_REVIEW_ORDERS = ['spot-first', 'review-first'] as const;

/**
 * A placement recipe's own order: `spot-first` enters picking before the pinned review, `review-first` exposes a
 * destination control in the review (`packages/deadvox/docs/crafting-layout.md`, "Order authored per placement
 * recipe"). The order is authored per recipe rather than derived from an id, category or name, so the field is
 * required on every placement result and absent from every item result, with no runtime fallback.
 */
export const RecipeSchema = pipe(
  strictObject({
    id: Id,
    category: Id,
    tags: array(Id),
    searchTerms: array(Name),
    result: union([
      ItemCountSchema,
      strictObject({ block: Id, count: literal(1) }),
      strictObject({ entity: Id, count: literal(1) }),
      /** A `boardings` cover attached to a standing door or window. */
      strictObject({ boarding: Id, count: literal(1) }),
    ]),
    /** Which side of its review a placement recipe opens on; see `PLACEMENT_REVIEW_ORDERS`. */
    placementReviewOrder: optional(picklist(PLACEMENT_REVIEW_ORDERS)),
    /** Block result for each horizontal build-facing axis. */
    facingBlocks: optional(strictObject({ x: Id, z: Id })),
    /**
     * Omitted means an ordinary craft. Item repair uses the result type; world repair names its entity type or terrain
     * block. A process is fired in its `processor` and finishes by itself (`packages/deadvox/docs/processors.md`).
     */
    kind: optional(picklist(['craft', 'repair', 'process'])),
    /** The furniture a process is fired in. */
    processor: optional(Id),
    /** `amount` is the repair at the lowest skill, so it must be more than 0 for every repair to restore something; perSkill adds
     * per skill level on top. Item repair is a fraction of condition and clamps at runtime; world repair (entity or block)
     * counts damage points, so perSkill may exceed 1 there. */
    repair: optional(
      strictObject({
        skill: capabilitySelection('skills'),
        amount: Positive,
        perSkill: NonNegative,
        entity: optional(Id),
        block: optional(Id),
        /** A condition band word that replaces the content default repair ceiling for this recipe (`packages/deadvox/DESIGN.md`, "Repair ceiling"). */
        ceiling: optional(Name),
      }),
    ),
    activation: optional(literal('sharpen')),
    /** Game minutes. */
    timeGameMinutes: PositiveGameMinutes,
    skillUnlock: optional(
      strictObject({
        skill: capabilitySelection('skills'),
        level: pipe(number(), integer(), minValue(SKILL_LEVEL_MIN), maxValue(SKILL_LEVEL_LEGENDARY)),
      }),
    ),
    /** Core progression stage (0-3) that must remain reachable without books; omitted for optional and book-only recipes. */
    coreStage: optional(picklist([0, 1, 2, 3])),
    skills: record(capabilitySelection('skills'), SkillLevel),
    qualities: record(Id, pipe(Count, minValue(1), maxValue(5))),
    components: array(pipe(array(RecipeInputSchema), nonEmpty('needs at least one alternative'))),
    consumeFitted: optional(vBoolean()),
    workstation: optional(nullable(Id)),
    /** A burning heat source of at least this level within reach, for as long as the work goes on. */
    heat: optional(strictObject({ level: pipe(number(), integer(), minValue(1)) })),
  }),
  check(
    // Held sharpening is its own action, which would leave the need unchecked.
    (recipe) => recipe.heat === undefined || recipe.activation === undefined,
    'held sharpening takes no heat',
  ),
  check(
    (recipe) => 'item' in recipe.result === (recipe.placementReviewOrder === undefined),
    'placementReviewOrder belongs to every placement recipe and no item recipe',
  ),
  check(
    (recipe) => recipe.facingBlocks === undefined || 'block' in recipe.result,
    'facingBlocks belongs only to block recipes',
  ),
);
