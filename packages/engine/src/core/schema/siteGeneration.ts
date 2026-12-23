import {
  array,
  check,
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
  variant,
} from 'valibot';
import { TREE_SHAPES, type TreeShape } from '../treeShapes.ts';
import { PositiveMetres } from './layouts.ts';
import { Count, Fraction, Id, NonNegative, Positive } from './primitives.ts';

/** Tree shapes in metres from the trunk's foot, built from half-metre slices (`src/core/vegetation.ts`, `treeShapes`). */
export const TreeCrownSchema = variant('kind', [
  /** Leaves filling an ellipsoid around the trunk. */
  strictObject({
    kind: literal('ellipsoid'),
    centreMetres: PositiveMetres,
    radiiMetres: tuple([PositiveMetres, PositiveMetres, PositiveMetres]),
  }),
  /** Square leaf layers from `baseMetres` up to `topMetres`, narrowing by `taper` metres per metre of height. */
  strictObject({
    kind: literal('cone'),
    baseMetres: NonNegative,
    topMetres: PositiveMetres,
    taper: Positive,
    minHalfWidthMetres: PositiveMetres,
  }),
]);

const TreeShapeSchema = pipe(
  strictObject({ crown: TreeCrownSchema, heightMetres: PositiveMetres, branchReachMetres: PositiveMetres }),
  check(({ crown }) => crown.kind !== 'cone' || crown.baseMetres < crown.topMetres, 'cone base must be below top'),
);

const TreesSchema = strictObject({
  trunkHalfWidthMetres: PositiveMetres,
  /** Two crossed branch layers, each this thick, the upper one this far below the trunk top. */
  branchLayer: strictObject({ topDropMetres: NonNegative, thicknessMetres: PositiveMetres }),
  shapes: strictObject(
    Object.fromEntries(TREE_SHAPES.map((shape) => [shape, TreeShapeSchema])) as Record<
      TreeShape,
      typeof TreeShapeSchema
    >,
  ),
});

import { capabilityField } from './capability.ts';

/**
 * A class whose ground is a mosaic of surfaces rather than one: each layer shows its surface where its own noise field
 * stands above a cut that falls from `edgeAbove` at the class edge to `coreAbove` `reachMetres` inside it, so the first
 * layer to hold wins and ground no layer holds shows `fallback`. Heights never change, and a mixed surface eases rises
 * as the class's own surface does, so a mix never changes where the ground can be walked; content validation holds
 * every mixed surface to that.
 * See `packages/engine/src/core/coverMix.ts`, `createCoverMix`.
 */
const CoverMixSchema = strictObject({
  reachMetres: PositiveMetres,
  fallback: Id,
  layers: pipe(
    array(
      strictObject({
        surface: Id,
        wavelengthMetres: PositiveMetres,
        seedSalt: Count,
        octaves: pipe(number(), integer('must be a whole number'), minValue(1), maxValue(4)),
        edgeAbove: Fraction,
        coreAbove: Fraction,
      }),
    ),
    minLength(1),
  ),
});

/** Rock knobs a class stands, and the shapes they draw from; see `packages/engine/src/core/vegetation.ts`, `knobPlacements`. */
const KnobsSchema = strictObject({
  /** The chance a knob cell holds a knob where the class lies; its cover share thins towards the class edge. */
  density: Fraction,
  shapes: pipe(array(Id), minLength(1)),
});

const KnobShapeSchema = strictObject({
  /**
   * Boxes in whole blocks from the knob's centre column, `y` 0 being the first block above its ground and `max` exclusive;
   * a negative `y` buries the foot, so a knob on a slope has no gap under it.
   */
  boxes: pipe(
    array(
      strictObject({
        min: tuple([pipe(number(), integer()), pipe(number(), integer()), pipe(number(), integer())]),
        max: tuple([pipe(number(), integer()), pipe(number(), integer()), pipe(number(), integer())]),
      }),
    ),
    minLength(1),
  ),
});

export const SiteGenerationSchema = strictObject({
  id: Id,
  capability: capabilityField('siteGeneration'),
  activeActorRadiusMetres: PositiveMetres,
  topography: strictObject({
    amplitudeMetres: NonNegative,
    wavelengthMetres: PositiveMetres,
    buildingMarginMetres: NonNegative,
    roadShoulderMetres: NonNegative,
    spawnMarginMetres: NonNegative,
  }),
  // The natural ground every site stands on; metres, so a block size never changes the landscape.
  terrain: pipe(
    strictObject({
      minHeightMetres: NonNegative,
      maxHeightMetres: NonNegative,
      beachBelowMetres: NonNegative,
      dirtDepthMetres: NonNegative,
      featureSizeMetres: PositiveMetres,
      octaves: pipe(number(), integer('must be a whole number'), minValue(1, 'must be 1 or more')),
    }),
    check(({ minHeightMetres, maxHeightMetres }) => minHeightMetres < maxHeightMetres, 'min height must be below max'),
  ),
  vegetation: strictObject({
    regionProfiles: record(
      Id,
      strictObject({
        density: Fraction,
        surface: optional(Id),
        mix: optional(CoverMixSchema),
        knobs: optional(KnobsSchema),
        /** How a woodland region's outline wanders; without it a region keeps its polygon's exact outline. */
        edge: optional(strictObject({ wavelengthMetres: PositiveMetres, variationMetres: NonNegative })),
        treeMix: pipe(array(picklist(TREE_SHAPES)), minLength(1)),
      }),
    ),
    crownMarginMetres: NonNegative,
    openDensity: Fraction,
    openTreeMix: pipe(array(picklist(TREE_SHAPES)), minLength(1)),
    obstacleMarginMetres: NonNegative,
    treeCellMetres: PositiveMetres,
    /** How far a tree may stray from its cell's centre on each axis. */
    treeJitterMetres: NonNegative,
    trees: TreesSchema,
    /** Cells of `cellMetres` each hold at most one knob, off its centre by up to `jitterMetres`. */
    knobs: optional(
      strictObject({
        cellMetres: PositiveMetres,
        jitterMetres: NonNegative,
        shapes: record(Id, KnobShapeSchema),
      }),
    ),
    forestHalfExtentMetres: PositiveMetres,
    forestTreeMix: pipe(array(picklist(TREE_SHAPES)), minLength(1)),
    forestDensityField: strictObject({
      wavelengthMetres: PositiveMetres,
      seedSalt: Count,
      floor: Fraction,
      gain: NonNegative,
      ceiling: Fraction,
    }),
  }),
  // One palette shared by every site kind: terrain, paving, trees and litter are block ids.
  palette: strictObject({
    terrain: strictObject({ grass: Id, dirt: Id, rock: Id, sand: Id, water: Id }),
    paving: Id,
    trees: strictObject({ trunk: Id, branch: Id, leaves: Id }),
    leafLitter: Id,
  }),
});
