import type { EventRuleDef, StartDef } from '@skelly/engine/content';
import { type ModIntake, type StartupContent, selectBundledMods } from '@skelly/engine/packs';
import {
  defaultViewRadiusM,
  type GameConfig,
  isReviewSite,
  makeConfig,
  requireStart,
  runStartId,
  siteDefaultStart,
} from '@skelly/engine/session';
import {
  AuthoredSite,
  BLOCK_SIZE,
  buildRunSite,
  ComposedSiteRefusal,
  createTerrainEvaluator,
  type LootContext,
  type LootPointSource,
  type PlacedActorSpawn,
  placementLootContext,
  type SiteComposition,
  sitePalette,
  type TerrainEvaluator,
  terrainShapeOf,
} from '@skelly/engine/world';
import type { SiteMapState } from './siteMapUrl.ts';

/** Ground beyond a drawn layout's bounds, so the site's blend into the seeded world shows. */
const OUTSIDE_MARGIN_METRES = 24;
/** Half the square drawn around a point when there is no layout to frame. */
const UNFRAMED_HALF_METRES = 128;

type BuiltLayout = AuthoredSite['layout'];
/**
 * What the map draws of a layout: the whole of a built one, or of a refused composed site its bounds and the buildings
 * and tracks placed before the refusal, with no start to measure from.
 */
type SiteMapLayout = Pick<BuiltLayout, 'bounds' | 'buildings' | 'tracks' | 'hordes'> & {
  player?: BuiltLayout['player'];
};

/** A composed site the game refuses: why, the refused ask, the rectangle it owns if any, and its last candidate. */
type SiteMapRefusal = ComposedSiteRefusal['refused'] & { message: string };

export interface SiteMapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** What the map can ask the built site about its buildings, through the accessors the game itself uses. */
interface SiteMapInspection {
  /** One layout building's loot context and points, as the game stocks them. */
  loot: (index: number) => { context: LootContext; points: readonly LootPointSource[] };
  actorSpawns: readonly PlacedActorSpawn[];
  /** The site's releases with their anchors resolved, authored and directed alike, as the session runs them. */
  eventRules: readonly EventRuleDef[];
}

export interface SiteMapModel {
  content: StartupContent;
  config: GameConfig;
  /** The layout the game builds for this site and seed; undefined for a site with none. */
  layout: SiteMapLayout | undefined;
  /** How the seed composed that layout; undefined for a site that is not composed. */
  composition: SiteComposition | undefined;
  /** Undefined for a site with no layout, or one the game refuses. */
  inspection: SiteMapInspection | undefined;
  /** Set when the game refuses the composed site; the map then draws what was composed before the refusal. */
  refusal: SiteMapRefusal | undefined;
  /** The start the game link opens; undefined for a site no start stands on. */
  start: StartDef | undefined;
  terrain: TerrainEvaluator;
  /** Metre bounds, on whole blocks. */
  bounds: SiteMapBounds;
  /** Block-grid bounds, upper edges exclusive. */
  blocks: SiteMapBounds;
  width: number;
  height: number;
}

/** The model's raster grid: one cell per block, from the bounds' north-west corner. */
export const siteMapGrid = (model: Pick<SiteMapModel, 'bounds'>) => ({
  originX: model.bounds.minX,
  originZ: model.bounds.minZ,
  cellSize: BLOCK_SIZE,
});

/** The content the map's link selects, kept apart from the model so a new seed reuses it. */
export const siteMapContent = (intake: ModIntake, state: Pick<SiteMapState, 'mods' | 'startMod'>): StartupContent => {
  const selection = selectBundledMods(intake, state.mods, [], { startMod: state.startMod, debug: true });
  if (selection.issues.length > 0) {
    throw new Error(selection.issues.map(({ message }) => message).join('\n'));
  }
  return selection.content;
};

/**
 * The start the map shows: the run's start when it stands on the shown site, else the site's own default. The run's
 * start is the one the overlay names, else the start mod's, else the content's; a named start or a start mod fixes
 * the site, so naming another is refused rather than drawing a world the linked run never builds.
 */
const startOfSite = (
  content: StartupContent,
  state: Pick<SiteMapState, 'site' | 'start'>,
): { site: string; start: StartDef | undefined } => {
  const runStart = requireStart(content, state.start ?? runStartId(content), true);
  const site = state.site ?? runStart.site;
  if (!isReviewSite(site, content.registry, true)) {
    throw new Error(`The loaded content defines no site "${site}"`);
  }
  if (runStart.site !== site) {
    if (content.startModStart !== undefined) {
      throw new Error(`The start mod starts on site "${runStart.site}", not "${site}"`);
    }
    if (state.start !== undefined) {
      throw new Error(`The start "${runStart.id}" stands on site "${runStart.site}", not "${site}"`);
    }
  }
  return { site, start: runStart.site === site ? runStart : siteDefaultStart(content, site, true) };
};

const framedBounds = (layout: SiteMapLayout | undefined, state: SiteMapState): SiteMapBounds => {
  if (layout && !state.overlay) {
    return {
      minX: layout.bounds.x0 - OUTSIDE_MARGIN_METRES,
      maxX: layout.bounds.x1 + OUTSIDE_MARGIN_METRES,
      minZ: layout.bounds.z0 - OUTSIDE_MARGIN_METRES,
      maxZ: layout.bounds.z1 + OUTSIDE_MARGIN_METRES,
    };
  }
  const center = state.overlay?.center ?? { x: 0, z: 0 };
  return {
    minX: center.x - UNFRAMED_HALF_METRES,
    maxX: center.x + UNFRAMED_HALF_METRES,
    minZ: center.z - UNFRAMED_HALF_METRES,
    maxZ: center.z + UNFRAMED_HALF_METRES,
  };
};

/**
 * What the map draws of the built site. Each kind of site that has something to draw is read here alone, so another
 * kind adds its branch in one place.
 */
const drawnSite = (
  built: ReturnType<typeof buildRunSite> | ComposedSiteRefusal,
): Pick<SiteMapModel, 'layout' | 'composition' | 'inspection' | 'refusal'> => {
  if (built instanceof ComposedSiteRefusal) {
    const { bounds, buildings, tracks, composition } = built.partial;
    return {
      layout: { bounds, buildings, tracks },
      composition,
      inspection: undefined,
      refusal: { ...built.refused, message: built.message },
    };
  }
  return built instanceof AuthoredSite
    ? {
        layout: built.layout,
        composition: built.composition,
        inspection: {
          loot: (index) => ({
            context: placementLootContext(built.placements[index]!),
            points: built.buildingLoot(index),
          }),
          actorSpawns: built.actorSpawns,
          eventRules: built.eventRules,
        },
        refusal: undefined,
      }
    : { layout: undefined, composition: undefined, inspection: undefined, refusal: undefined };
};

/**
 * The site the game builds, or the refusal of a composed site the game would refuse, so the map draws how far the
 * composer got; any other failure still stops the map. Why the game refuses while the map draws:
 * `docs/decisions/0010-composed-sites.md`, "Refused asks".
 */
const buildOrRefusal = (config: GameConfig, registry: StartupContent['registry']) => {
  try {
    return buildRunSite(config, registry);
  } catch (error) {
    if (error instanceof ComposedSiteRefusal) {
      return error;
    }
    throw error;
  }
};

/** What the map reads of the built site, without the ground and raster a drawing needs. */
export type SiteMapSite = Pick<
  SiteMapModel,
  'content' | 'config' | 'layout' | 'composition' | 'inspection' | 'refusal' | 'start'
>;

/** What building one seed's site reads of the map's state. */
export type SiteMapSiteRequest = Pick<SiteMapState, 'seed' | 'site' | 'start' | 'storeys' | 'density'>;

const builtSite = (content: StartupContent, state: SiteMapSiteRequest) => {
  const { registry } = content;
  const { site, start } = startOfSite(content, state);
  const config = makeConfig(state.seed, defaultViewRadiusM(content), content);
  Object.assign(config, {
    site,
    // As the game reads them from the start, unless the map's link overrides them.
    storeys: state.storeys ?? start?.storeys ?? 1,
    density: state.density ?? start?.density ?? null,
    debug: true,
    ...(start ? { startId: start.id } : {}),
  });
  const built = buildOrRefusal(config, registry);
  return { built, site: { content, config, start, ...drawnSite(built) } satisfies SiteMapSite };
};

/**
 * Builds the site through the game's own path, as the map does, for a reader that draws nothing: the seed sweep. See
 * `docs/review-map.md`, "Summary across seeds".
 */
export const siteMapSite = (content: StartupContent, state: SiteMapSiteRequest): SiteMapSite =>
  builtSite(content, state).site;

/** Builds the site through the game's own path, so the map draws the layout the game builds for this seed. */
export const siteMapModel = (content: StartupContent, state: SiteMapState): SiteMapModel => {
  const { registry } = content;
  const { built, site } = builtSite(content, state);
  const { config, layout } = site;
  const terrain = createTerrainEvaluator({
    seed: config.seed,
    scale: config.scale,
    blocks: sitePalette(registry).terrain,
    shape: terrainShapeOf(registry),
    // A refused site has no terrain plan of its own, so its partial layout stands on the natural ground.
    site: (built instanceof ComposedSiteRefusal ? undefined : built?.terrain) ?? { kind: 'natural' },
    structures: [],
  });
  const requested = framedBounds(layout, state);
  const blocks = {
    minX: Math.floor(requested.minX / BLOCK_SIZE),
    maxX: Math.round(requested.maxX / BLOCK_SIZE),
    minZ: Math.floor(requested.minZ / BLOCK_SIZE),
    maxZ: Math.round(requested.maxZ / BLOCK_SIZE),
  };
  return {
    ...site,
    terrain,
    bounds: {
      minX: blocks.minX * BLOCK_SIZE,
      maxX: blocks.maxX * BLOCK_SIZE,
      minZ: blocks.minZ * BLOCK_SIZE,
      maxZ: blocks.maxZ * BLOCK_SIZE,
    },
    blocks,
    width: blocks.maxX - blocks.minX,
    height: blocks.maxZ - blocks.minZ,
  };
};
