import {
  array,
  check,
  finite,
  integer,
  maxValue,
  minLength,
  minValue,
  number,
  optional,
  picklist,
  pipe,
  strictObject,
} from 'valibot';
import { GraphicsOptionsSchema } from '../graphics.ts';
import { SHADOW_DISTANCE_RANGE } from '../mood.ts';
import { capabilityField } from './capability.ts';
import { Degrees } from './layouts.ts';
import { Color, Count, Fraction, Id, NonNegative, Positive, PositiveRealSeconds, range } from './primitives.ts';

/** The view radii a run accepts, from the content default or a debug hash. */
export const VIEW_RADIUS_BOUNDS_M = { min: 32, max: 256 } as const;

/** @internal Admission budgets bound load-time work and allocation, independently of authored look defaults. */
export const SMOKE_RESOURCE_LIMITS = {
  frameCount: 64,
  frameSize: 256,
  octaves: 8,
  atlasPixels: 1_048_576,
  generationSamples: 4_194_304,
  maxSprites: 16_384,
  maxPerCell: 64,
  timingSamples: 16_384,
} as const;
/** A view radius in metres, within the bounds a run accepts. */
export const ViewRadiusM = pipe(
  number(),
  finite(),
  minValue(VIEW_RADIUS_BOUNDS_M.min),
  maxValue(VIEW_RADIUS_BOUNDS_M.max),
);

/** An inclusive { min, max } range of one kind of number. */
const orderedRange = (item: typeof NonNegative | typeof Positive) =>
  pipe(
    strictObject({ min: item, max: item }),
    check(({ min, max }) => min <= max, 'min must not be more than max'),
  );

export const GraphicsTuningSchema = strictObject({
  id: Id,
  capability: capabilityField('graphics'),
  nearPlaneMetres: Positive,
  playerViewFovDegrees: pipe(number(), finite(), minValue(1), maxValue(179)),
  /**
   * How much further from a wall the player's own camera stays than its near plane reaches. See
   * `packages/deadvox/docs/body-point-clearance.md`, "Margins are content".
   */
  cameraWallPadMetres: NonNegative,
  smoke: strictObject({
    resolution: pipe(
      number(),
      check((value) => [1, 0.5, 0.25].includes(value), 'must be full, half or quarter'),
    ),
    timingSamples: pipe(number(), integer(), minValue(1), maxValue(SMOKE_RESOURCE_LIMITS.timingSamples)),
    defaultPath: picklist(['billboards', 'march']),
    frames: pipe(
      strictObject({
        frameCount: pipe(number(), integer(), minValue(2), maxValue(SMOKE_RESOURCE_LIMITS.frameCount)),
        frameSize: pipe(number(), integer(), minValue(2), maxValue(SMOKE_RESOURCE_LIMITS.frameSize)),
        loopGameSeconds: Positive,
        turbulence: NonNegative,
        frequency: Positive,
        octaves: pipe(number(), integer(), minValue(1), maxValue(SMOKE_RESOURCE_LIMITS.octaves)),
        persistence: Fraction,
        edgePower: Positive,
        seed: pipe(number(), integer()),
      }),
      check(({ frameCount, frameSize, octaves }) => {
        const pixels = frameCount * frameSize * frameSize;
        return (
          pixels <= SMOKE_RESOURCE_LIMITS.atlasPixels && pixels * octaves <= SMOKE_RESOURCE_LIMITS.generationSamples
        );
      }, 'smoke atlas exceeds the generation budget'),
    ),
    billboards: pipe(
      strictObject({
        maxSprites: pipe(number(), integer(), minValue(1), maxValue(SMOKE_RESOURCE_LIMITS.maxSprites)),
        maxPerCell: pipe(number(), integer(), minValue(1), maxValue(SMOKE_RESOURCE_LIMITS.maxPerCell)),
        spritesPerDensity: Positive,
        sizeCells: Positive,
        sizePerDensity: NonNegative,
        maxSizeCells: pipe(Positive, maxValue(1 / Math.SQRT2)),
        opacityPerDensity: Positive,
        grey: Color,
        nearFadeStartMetres: NonNegative,
        nearFadeEndMetres: Positive,
        maxScreenFraction: pipe(Positive, maxValue(1)),
        motionFadeFraction: pipe(Positive, maxValue(0.5)),
      }),
      check(
        (value) => value.sizeCells <= value.maxSizeCells && value.nearFadeStartMetres < value.nearFadeEndMetres,
        'sprite size and near fade must be ordered',
      ),
    ),
  }),
  opticLens: strictObject({
    rimSoftness: pipe(Positive, maxValue(0.5)),
    reticleAntiAliasWidth: pipe(Positive, maxValue(2)),
  }),
  /**
   * The view radius a run starts with: what is meshed and drawn, and where the distance fog must be complete.
   * Streaming loads past it, so it sets the world's load as well as its look.
   */
  viewRadiusM: ViewRadiusM,
  readyRadiusM: pipe(number(), finite(), minValue(0)),
  /** How far past the view radius terrain stays loaded and drawn, so a column on the edge does not churn. */
  streamHysteresisM: pipe(Positive, finite()),
  /**
   * The camera's far plane as a multiple of where the fog ends. Fog goes by horizontal distance; a
   * larger scale lets more of what is far above or below the camera stay unfogged, and culls less
   * (`packages/presentation/src/render/distanceFog.ts`).
   */
  fogFarPlaneScale: pipe(number(), finite(), minValue(1)),
  /**
   * The distance fog's curve between a look's fog start and end: fog = t ** exponent, t running 0 to 1 over the band.
   * Above 1 the fog stays thin over most of the band and closes late, so far silhouettes keep their shape while the
   * view's edge still ends in pure fog colour.
   */
  fogCurveExponent: pipe(number(), finite(), minValue(0.25), maxValue(8)),
  itemPictureCacheCapacity: pipe(number(), integer(), minValue(1)),
  /** The inventory picture camera's margin around a model's fitted bounds. */
  itemPicture: strictObject({ framing: Positive }),
  modelLoadConcurrency: pipe(number(), integer(), minValue(1)),
  /** Retries of a model fetch that hit a passing server or network error, and the first wait, which doubles. */
  modelFetchRetry: strictObject({ retries: Count, backoffRealSeconds: NonNegative }),
  skyJobsInFlight: pipe(number(), integer(), minValue(2)),
  /**
   * Real time a loading frame may spend on each kind of atomic GPU work: program link checks without parallel
   * compilation, and geometry buffer uploads (`packages/presentation/src/render/frameBudget.ts`, `frameAllowance`).
   */
  gpuLoadingRealSecondsPerFrame: PositiveRealSeconds,
  loadingRealSecondsPerWorkUnit: PositiveRealSeconds,
  /**
   * The side, in chunks, of the square area one instanced batch of standing furniture covers. A larger area draws
   * fewer batches but culls less of what is out of view (`packages/presentation/src/render/furniture.ts`).
   */
  furnitureSectorChunks: pipe(number(), integer(), minValue(1)),
  skyPreloadRings: Count,
  /** Terrain columns admitted per frame while streaming (`packages/engine/src/game/streamer.ts`, `update`). */
  columnsPerFrame: pipe(number(), integer(), minValue(1)),
  /**
   * Dedicated workers that compute terrain columns ahead of admission, how many missing columns they are asked
   * for, nearest first, and how many columns may be running or staged at once
   * (`packages/engine/docs/decisions/terrain-workers.md`, "Decision").
   */
  terrainWorkers: strictObject({
    count: pipe(number(), integer(), minValue(1)),
    lookaheadColumns: pipe(number(), integer(), minValue(1)),
    maxOutstandingColumns: pipe(number(), integer(), minValue(1)),
  }),
  /** Diffuse sky visibility drawn where a sky field has no answer yet (`packages/deadvox/DESIGN.md`, "Light"). */
  unbuiltSkyCap: Fraction,
  /** The sky gradient vehicle finishes reflect (`packages/deadvox/GRAPHICS.md`, "Vehicle finishes"). */
  vehicleReflection: strictObject({
    cubeSize: pipe(
      number(),
      integer(),
      minValue(16),
      check((size) => Number.isInteger(Math.log2(size)), 'must be a power of two'),
    ),
    skyDrift: Fraction,
    zenithHeight: pipe(Positive, maxValue(1)),
    groundEdge: pipe(Positive, maxValue(1)),
    strength: Positive,
    horizonGain: Positive,
    coatGrazing: Fraction,
  }),
  /** Camera URL writes wait for a settled view, except after this much movement keeps a shared link reasonably current. */
  debugCameraUrl: strictObject({
    settleRealSeconds: PositiveRealSeconds,
    positionWriteThresholdMetres: Positive,
    rotationWriteThresholdDegrees: pipe(number(), finite(), minValue(0.1), maxValue(180)),
  }),
  sunShadow: pipe(
    strictObject({
      defaultReachMetres: pipe(
        number(),
        integer(),
        minValue(SHADOW_DISTANCE_RANGE.min),
        maxValue(SHADOW_DISTANCE_RANGE.max),
      ),
      debugReachMetres: pipe(
        array(pipe(number(), integer(), minValue(SHADOW_DISTANCE_RANGE.min), maxValue(SHADOW_DISTANCE_RANGE.max))),
        minLength(1),
      ),
      /** See `packages/engine/src/core/mood.ts`, `SunShadowTuning`. */
      redraw: strictObject({
        positionTexels: Positive,
        directionChordSquared: Positive,
        idleFrames: pipe(number(), integer(), minValue(1)),
        meshFrames: pipe(number(), integer(), minValue(1)),
      }),
      redrawTrace: pipe(
        strictObject({
          windowFrames: pipe(number(), integer(), minValue(1)),
          rowCap: pipe(number(), integer(), minValue(1)),
        }),
        check(({ windowFrames, rowCap }) => rowCap >= windowFrames, 'rowCap must cover windowFrames'),
      ),
    }),
    check(
      ({ defaultReachMetres, debugReachMetres }) =>
        new Set(debugReachMetres).size === debugReachMetres.length && debugReachMetres.includes(defaultReachMetres),
      'sun shadow reaches must be unique and include the default',
    ),
  ),
  /** The inventory item viewer: opening pose, drag and wheel response, and zoom range around the opening zoom of 1. */
  itemViewer: pipe(
    strictObject({
      /** Half the view's shorter side per bounding radius at zoom 1. */
      framing: Positive,
      /** For a world-work target, measured from its front. */
      startYawDegrees: Degrees,
      startPitchDegrees: Degrees,
      pitchLimitDegrees: pipe(number(), minValue(0), maxValue(90)),
      degreesPerPixel: Positive,
      /** One press of a world-work target's turn control; the target view shares this pose and renderer. */
      turnStepDegrees: Positive,
      zoomPerWheelPixel: Positive,
      zoomMin: Positive,
      zoomMax: Positive,
    }),
    check(({ zoomMin, zoomMax }) => zoomMin <= 1 && zoomMax >= 1, 'zoom range must include 1'),
    check(
      ({ startPitchDegrees, pitchLimitDegrees }) => Math.abs(startPitchDegrees) <= pitchLimitDegrees,
      'start pitch must be within the pitch limit',
    ),
  ),
  /**
   * A Work on view's marking of an anchored site its model draws no socket art for, so a site needs no content to show:
   * its pick box's edges, as thick as `edgeBlocks` in the model's frame.
   */
  siteMark: strictObject({ color: Color, edgeBlocks: Positive }),
  /**
   * The see-through result a placement recipe's picking holds at its aimed spot, tinted by whether the engine
   * admits the spot (`CraftCommands.previewPlacement`): one tint for a valid spot, one for a refused one, and how
   * see-through the model stands.
   */
  placementGhost: strictObject({ validTint: Color, refusedTint: Color, opacity: Fraction }),
  mobActors: strictObject({ maxCorpses: Count }),
  gore: strictObject({
    dropletCap: Count,
    splatCap: Count,
    dropletSpawnsPerFrame: Count,
    dripSourceCap: Count,
    /**
     * Flesh chunks thrown with the blood on every carve and on hard hits
     * (`packages/presentation/src/render/gore.ts`, `Gore.carved` and `Gore.wounded`): which models, how many a throw starts, the pool they recycle oldest first, how they fly,
     * spin and fade. A row without it throws none.
     */
    chunks: optional(
      strictObject({
        models: pipe(array(Id), minLength(1, 'must name at least one model')),
        cap: Count,
        perThrow: range(Count),
        /** The least damage of one hit that throws chunks from any enemy. */
        hardHitDamage: Positive,
        speedMetresPerRealSecond: orderedRange(NonNegative),
        /** How far a chunk's launch fans from the strike, as a share of its direction. */
        spreadFraction: NonNegative,
        spinRadiansPerRealSecond: orderedRange(NonNegative),
        /** Size against the model's own. */
        scale: orderedRange(Positive),
        /** Also the life of the splat a landed chunk lies on, so no bare splat is left where a chunk was. */
        lifetimeRealSeconds: Positive,
        /** The end of its lifetime over which a chunk shrinks away and its splat fades. */
        fadeRealSeconds: Positive,
        /** The splat a landed chunk lies on: small enough that the chunk stands out from it, not lost in it. */
        landedSplatRadiusMetres: orderedRange(Positive),
      }),
    ),
  }),
  ...GraphicsOptionsSchema.entries,
});
