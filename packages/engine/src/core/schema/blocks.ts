import {
  array,
  check,
  gtValue,
  integer,
  literal,
  maxValue,
  minLength,
  minValue,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
  tuple,
  union,
  boolean as vBoolean,
} from 'valibot';
import { footstepSoundId } from '../footsteps.ts';
import { MELEE_MOTIONS } from '../meleeMotion.ts';
import { TREE_SHAPES, type TreeShape } from '../treeShapes.ts';
import { BlowSoundsSchema } from './blowSounds.ts';
import { capabilityField } from './capability.ts';
import {
  Color,
  Count,
  Fraction,
  Id,
  Name,
  NonNegative,
  Positive,
  PositiveGameMinutes,
  PositiveRealSeconds,
  QualityLevel,
  SimRate,
} from './primitives.ts';

// ---- blocks ----

/**
 * Procedural surface patterns, drawn in the chunk shader. The index is the id the mesher
 * emits and the shader switches on (render/chunks.ts), so append, never reorder.
 */
export const BLOCK_PATTERNS = [
  'none',
  'brick',
  'planks',
  'cobble',
  'dressed',
  'rough',
  'tiles',
  'siding',
  'corrugated',
  'shingles',
  'noise',
  'camo',
  'rock',
  'scree',
  'heather',
] as const;

/**
 * The patterns that colour a block themselves, as camo does, and the names their block must give: colours in
 * `patternColors`, amounts in `patternValues`. One set serves every block of the pattern (the first block's, see
 * `packages/presentation/src/render/colourPatterns.ts`, `colourPatternConfigs`), so two blocks cannot share a pattern
 * with different looks.
 */
export const PATTERN_SETTINGS = {
  rock: {
    colors: ['cool', 'warm', 'lichen', 'lichen_warm', 'moss'],
    values: ['lichen', 'joints'],
  },
  scree: { colors: ['cool', 'warm'], values: [] },
  heather: { colors: ['stem', 'green', 'bloom', 'gap'], values: ['bloom'] },
} as const satisfies Partial<
  Record<(typeof BLOCK_PATTERNS)[number], { colors: readonly string[]; values: readonly string[] }>
>;

const PositiveFraction = pipe(Fraction, gtValue(0, 'must be above 0'));

/**
 * How damage shows on a cell's exposed faces: each step reveals its share of the crack tree once the damage fraction
 * reaches `from`, so a crack only grows as damage rises. No steps, no crack.
 */
const CrackPatternSchema = pipe(
  strictObject({
    color: Color,
    opacity: Fraction,
    /** Stroke width at the crack root, in block-face units. */
    widthBlocks: PositiveFraction,
    strands: pipe(Count, minValue(1)),
    /** Most a strand strays from an even split around the root, as a share of that split; at most half keeps order. */
    strandSpacingJitter: pipe(NonNegative, maxValue(0.5)),
    segments: pipe(Count, minValue(1)),
    jitterRadians: NonNegative,
    branchChance: Fraction,
    /** Most the root strays from the face centre along each face axis; at most half a face keeps it on the face. */
    rootSpreadBlocks: pipe(NonNegative, maxValue(0.5)),
    strandLengthBlocks: PositiveFraction,
    branchSwingRadians: pipe(NonNegative, maxValue(Math.PI)),
    /** A branch's step length as a share of its parent's, so branches stay finer than what they split from. */
    branchStepFactor: PositiveFraction,
    /** A branch's segment count as a share of what its parent has left, rounded up so a branch has at least one. */
    branchSegmentShare: PositiveFraction,
    /** Stroke width at the crack tip as a share of `widthBlocks`, so a crack tapers as it runs. */
    tipWidthFactor: Fraction,
    /**
     * Crack growth below the repair ceiling: `from` is a share of the condition range from the ceiling down to ruin,
     * so a step from 0 starts the crack the moment a cell drops below the ceiling (`packages/deadvox/DESIGN.md`,
     * "Damaged terrain cracks").
     */
    steps: array(strictObject({ from: Fraction, reach: PositiveFraction })),
  }),
  check(
    ({ steps }) =>
      steps.every((step, at) => at === 0 || (step.from > steps[at - 1]!.from && step.reach > steps[at - 1]!.reach)),
    'crack steps need strictly rising thresholds and reach',
  ),
);

const BlockYieldSchema = strictObject({ item: Id, count: pipe(Count, minValue(1)) });
const FellShapeSchema = strictObject({
  timeGameMinutes: PositiveGameMinutes,
  outputs: pipe(array(BlockYieldSchema), minLength(1)),
});
const FellSchema = strictObject({
  /** Every quality is needed, each from a handheld; none means bare hands. */
  qualities: record(Id, QualityLevel),
  shapes: strictObject(
    Object.fromEntries(TREE_SHAPES.map((shape) => [shape, FellShapeSchema])) as Record<
      TreeShape,
      typeof FellShapeSchema
    >,
  ),
});
const DigSchema = strictObject({
  timeGameMinutes: PositiveGameMinutes,
  outputs: pipe(array(BlockYieldSchema), minLength(1)),
});
const FallResultSchema = union([
  strictObject({ block: Id }),
  strictObject({ yields: pipe(array(BlockYieldSchema), minLength(1)) }),
]);

export const BlockMaterialSchema = strictObject({
  id: Id,
  minimumStrength: NonNegative,
  durability: Positive,
  resistance: record(Id, Fraction),
  massKg: Positive,
  /** Metres of non-beam sideways reach, or beam clear span when a member has no override. */
  span: NonNegative,
  structural: vBoolean(),
  crumblesUnderLoad: vBoolean(),
  fallsTo: FallResultSchema,
  flammability: optional(
    strictObject({
      ignitionStrength: NonNegative,
      burnDurationGameMinutes: PositiveGameMinutes,
      burnsTo: Id,
    }),
  ),
  /** Whether blows can break blocks of this material; `false` keeps every block standing through any strike. */
  breakable: vBoolean(),
  rubble: array(BlockYieldSchema),
  /** Game minutes to take apart one rubble cell of this material's fallen form. */
  rubbleClearTimeGameMinutes: PositiveGameMinutes,
  blowSounds: BlowSoundsSchema,
  broken: strictObject({ tint: Color, strength: Fraction }),
  cracks: CrackPatternSchema,
});

export const FireTuningSchema = strictObject({
  id: Id,
  capability: capabilityField('fireTuning'),
  cellsPerTick: pipe(Count, minValue(1)),
});

/** How a support cascade paces itself (`packages/deadvox/SLICE-5.md`, "Support"). */
export const SupportTuningSchema = strictObject({
  id: Id,
  capability: capabilityField('supportTuning'),
  /** Most cascade cells judged in one physics tick; the rest wait for the next tick, so a cascade never stalls a tick. */
  cascadeCellsPerTick: pipe(Count, minValue(1)),
  /** Most cells one strike reads, the trunk cell included, when looking for canopy on a trunk; a search that runs out refuses the blow. */
  trunkSearchCells: pipe(Count, minValue(1)),
  /** Most cells read to say which tree a trunk belongs to, overlapping boxes included; past it no tree is named. */
  fellTreeCells: pipe(Count, minValue(1)),
  crushDamage: NonNegative,
  crushCause: Name,
  suffocationDamagePerSimSecond: NonNegative,
  suffocationCause: Name,
  pushStepMetres: Positive,
  pushSearchCells: pipe(Count, minValue(1)),
  buriedMurk: pipe(Fraction, maxValue(0.95)),
  buriedAudioCutoffHz: Positive,
  buriedVignette: strictObject({
    strength: Fraction,
    pulseDepth: Fraction,
    pulsePeriodRealSeconds: PositiveRealSeconds,
    color: Color,
  }),
});

// Camo needs the block-wide palette; a liquid face has no palette of its own.
const LiquidFace = strictObject({
  brightness: Positive,
  pattern: picklist(BLOCK_PATTERNS.filter((pattern) => pattern !== 'camo')),
});

const LiquidBlock = strictObject({
  pace: pipe(
    tuple([PositiveFraction, PositiveFraction, PositiveFraction]),
    check(([edge, shelf, deep]) => edge > shelf && shelf > deep, 'pace must fall with depth'),
  ),
  verticalMetresPerSimSecond: SimRate,
  eyeClearanceMetres: Positive,
  surface: strictObject({ shelf: LiquidFace, deep: LiquidFace }),
});

export const BlockSchema = strictObject({
  id: Id,
  material: Id,
  /** One load description per block; strut bearing always descends one row. */
  loadPath: optional(
    union([
      strictObject({ kind: literal('strut'), bearing: picklist(['-x', '+x', '-z', '+z']) }),
      strictObject({
        kind: literal('beam'),
        axis: picklist(['x', 'z']),
        /** Clear length between two bearing ends, in metres. */
        span: optional(NonNegative),
      }),
    ]),
  ),
  strut: optional(
    strictObject({
      rise: picklist(['+x', '-x', '+z', '-z']),
      widthBlocks: pipe(Positive, maxValue(0.5)),
    }),
  ),
  fallsTo: optional(FallResultSchema),
  /** Open geometry can opt out rather than painting cube-face cracks across its gaps. */
  cracks: optional(vBoolean()),
  /** Content derives an oriented burnt variant rather than changing shape in the fire mechanism. */
  burnsTo: optional(Id),
  name: Name,
  color: Color,
  /** Blocks movement independently of sight and render geometry. */
  solid: vBoolean(),
  /** Blocks sight/aim/picking; ordinary blocks inherit their movement rule when omitted. */
  opaque: optional(vBoolean()),
  soundBlocking: optional(vBoolean()),
  /** A medium the body can be in, such as water; never derived from `solid`, since air is not solid either. */
  liquid: optional(LiquidBlock),
  /**
   * The liquid a vessel takes from this medium's exposed top. Stated, never inferred from the medium, so that water to
   * wade in is not a supply until content says so.
   */
  collectsLiquid: optional(Id),
  /**
   * Cells of ground a one-block rise of this block eases over, 0 when omitted: a hard edge. See
   * `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`, "Decision".
   */
  rampLength: optional(Count),
  /**
   * Whose slopes may lie on this block, stated exactly when it has a ramp length: any raised block that eases, or only
   * its own block, so a verge above tidy paving keeps a square edge while the paving still eases its own rises. See
   * `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`, "Decision".
   */
  slopesFrom: optional(picklist(['any', 'own'], 'slopesFrom must be any or own')),
  meleePass: optional(
    strictObject({
      motions: array(picklist(MELEE_MOTIONS)),
      minimumActorReachMetres: Positive,
    }),
  ),
  /** Poles stay inside the occupied cell, so they need no separate collision rule. */
  fencePosts: optional(
    strictObject({
      widthBlocks: pipe(Positive, maxValue(1)),
      spacingBlocks: pipe(number(), integer(), minValue(1)),
    }),
  ),
  /** Open wire geometry; wireFraction controls coverage, while color supplies the tint. */
  wireMesh: optional(
    strictObject({
      cellsPerBlock: pipe(number(), integer(), minValue(1), maxValue(16)),
      wireFraction: pipe(number(), minValue(0.01), maxValue(0.5)),
    }),
  ),
  /** Content-owned brushing events: gentle movement and fast movement. */
  rustle: optional(strictObject({ gentle: Id, fast: Id })),
  footsteps: optional(strictObject({ player: Id })),
  drops: optional(record(Id, Id)),
  /** Surface pattern; `none` when omitted. */
  pattern: optional(picklist(BLOCK_PATTERNS)),
  /** Whether render-only site weathering may affect this built material. */
  weatherable: optional(vBoolean()),
  /**
   * Whether this natural ground frays into the softEdge ground beside it; tracks, floors and sand keep hard edges. At
   * most `BLEND_CLASS_LIMIT` looks (pattern and colour) may do so; see `packages/engine/src/core/softEdge.ts`.
   */
  softEdge: optional(vBoolean()),
  /**
   * Set on a leg: a horde that notices its prey up there strikes a column of it to bring down what it carries
   * (`packages/deadvox/DESIGN.md`, "Hordes at a tower's legs"). `durability` is the damage it takes to break it in that
   * siege, in the place of its material's, which every other blow keeps to.
   */
  siegeLeg: optional(strictObject({ durability: Positive })),
  /** A tree's part: a trunk that carries canopy refuses a blow, so felling stays a separate system. */
  tree: optional(picklist(['trunk', 'canopy'])),
  /** What felling a standing tree from this trunk asks and pays, by the shape that was planted. */
  fell: optional(FellSchema),
  /** What digging this block takes and pays where it is still the ground the world made. */
  dig: optional(DigSchema),
  /** Four-colour palette read only by the `camo` surface pattern. */
  patternPalette: optional(tuple([Color, Color, Color, Color])),
  /** Washout amount in [0, 1], read only by the `camo` surface pattern. */
  patternWashout: optional(pipe(number(), minValue(0), maxValue(1))),
  /** Named colours read by a self-colouring pattern; the names are `PATTERN_SETTINGS`' `colors`. */
  patternColors: optional(record(Id, Color)),
  /** Named amounts in [0, 1] read by a self-colouring pattern; the names are `PATTERN_SETTINGS`' `values`. */
  patternValues: optional(record(Id, pipe(number(), minValue(0), maxValue(1)))),
});

/** One row per family and block, so a mod adding a block adds its rows without restating a family's others. */
export const FootstepSoundSchema = pipe(
  strictObject({ id: Id, family: Id, block: Id, sound: Id }),
  check(
    ({ id, family, block }) => id === footstepSoundId(family, block),
    'id must be <family length>_<family>_<block>',
  ),
);
